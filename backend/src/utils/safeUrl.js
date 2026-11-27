const dns = require("node:dns").promises;
const net = require("node:net");
const ipaddr = require("ipaddr.js");

const ALLOWED_PORTS = new Set(["80", "443"]);
const DNS_TIMEOUT_MS = 5000;
const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".lan",
  ".home",
];

// IANA IPv4 Special-Purpose Address Registry, updated 2025-10-09.
// More-specific globally reachable exceptions are handled before their containing ranges.
const IPV4_GLOBAL_EXCEPTIONS = new Set([
  "192.0.0.9",
  "192.0.0.10",
  "192.88.99.2", // IANA 6a44 Relay Anycast.
]);
const IPV4_NON_GLOBAL_RANGES = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "240.0.0.0/4",
].map((range) => ipaddr.parseCIDR(range));

// IANA IPv6 Special-Purpose Address Registry, updated 2025-10-09. More-specific
// globally reachable allocations within 2001::/23 are handled before its denial.
const IPV6_GLOBAL_UNICAST_RANGE = ipaddr.parseCIDR("2000::/3");
const IPV6_NAT64_RANGE = ipaddr.parseCIDR("64:ff9b::/96");
const IPV6_GLOBAL_EXCEPTIONS = [
  "2001:1::1/128",
  "2001:1::2/128",
  "2001:1::3/128",
  "2001:3::/32",
  "2001:4:112::/48",
  "2001:20::/28",
  "2001:30::/28",
].map((range) => ipaddr.parseCIDR(range));
const IPV6_NON_GLOBAL_RANGES = [
  "64:ff9b:1::/48",
  "100::/64",
  "100:0:0:1::/64",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
  "5f00::/16",
  "fc00::/7",
  "fe80::/10",
].map((range) => ipaddr.parseCIDR(range));

class SafeUrlError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SafeUrlError";
    this.code = code;
  }
}

function matchesAnyRange(address, ranges) {
  return ranges.some((range) => address.match(range));
}

function isPublicIPv4(address) {
  if (IPV4_GLOBAL_EXCEPTIONS.has(address.toString())) {
    return true;
  }
  if (matchesAnyRange(address, IPV4_NON_GLOBAL_RANGES)) {
    return false;
  }
  return address.range() === "unicast";
}

function isPublicIPv6(address) {
  if (matchesAnyRange(address, IPV6_GLOBAL_EXCEPTIONS)) {
    return true;
  }

  if (address.match(IPV6_NAT64_RANGE)) {
    const embeddedIPv4 = ipaddr.fromByteArray(address.toByteArray().slice(12));
    return isPublicIPv4(embeddedIPv4);
  }

  if (matchesAnyRange(address, IPV6_NON_GLOBAL_RANGES)) {
    return false;
  }
  return address.match(IPV6_GLOBAL_UNICAST_RANGE) && address.range() === "unicast";
}

function isPublicAddress(address) {
  try {
    const parsed = ipaddr.parse(address);
    if (parsed.kind() === "ipv4") {
      return isPublicIPv4(parsed);
    }
    if (parsed.isIPv4MappedAddress()) {
      return isPublicIPv4(parsed.toIPv4Address());
    }
    return isPublicIPv6(parsed);
  } catch {
    return false;
  }
}

function parseHttpUrl(input, baseUrl) {
  let url;

  try {
    url = new URL(input, baseUrl);
  } catch {
    throw new SafeUrlError("INVALID_URL", "Provide a valid HTTP or HTTPS URL.");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new SafeUrlError("INVALID_URL", "Only HTTP and HTTPS URLs are allowed.");
  }

  if (url.username || url.password) {
    throw new SafeUrlError("INVALID_URL", "URLs containing credentials are not allowed.");
  }

  if (url.port && !ALLOWED_PORTS.has(url.port)) {
    throw new SafeUrlError("UNSAFE_URL", "The destination port is not allowed.");
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new SafeUrlError("UNSAFE_URL", "The destination is not allowed.");
  }

  url.hash = "";
  return { url, hostname };
}

async function lookupAll(hostname, resolver = dns.lookup, timeoutMs = DNS_TIMEOUT_MS) {
  let timeout;
  try {
    return await Promise.race([
      resolver(hostname, { all: true, verbatim: true }),
      new Promise((resolve, reject) => {
        timeout = setTimeout(
          () =>
            reject(new SafeUrlError("DNS_TIMEOUT", "The destination could not be verified.")),
          timeoutMs
        );
      }),
    ]);
  } catch (error) {
    if (error instanceof SafeUrlError) {
      throw error;
    }
    throw new SafeUrlError("UNSAFE_URL", "The destination could not be verified.");
  } finally {
    clearTimeout(timeout);
  }
}

async function validateAndResolve(input, baseUrl, options = {}) {
  const { url, hostname } = parseHttpUrl(input, baseUrl);
  const unwrappedHostname = hostname.replace(/^\[|\]$/g, "");

  if (net.isIP(unwrappedHostname)) {
    if (!isPublicAddress(unwrappedHostname)) {
      throw new SafeUrlError("UNSAFE_URL", "The destination is not allowed.");
    }
    return {
      url,
      hostname: unwrappedHostname,
      address: unwrappedHostname,
      family: net.isIP(unwrappedHostname),
    };
  }

  const addresses = await lookupAll(
    unwrappedHostname,
    options.lookup || dns.lookup,
    options.timeoutMs || DNS_TIMEOUT_MS
  );
  if (
    addresses.length === 0 ||
    addresses.some((entry) => !isPublicAddress(entry.address))
  ) {
    throw new SafeUrlError("UNSAFE_URL", "The destination is not allowed.");
  }

  return {
    url,
    hostname: unwrappedHostname,
    address: addresses[0].address,
    family: addresses[0].family,
  };
}

module.exports = {
  SafeUrlError,
  isPublicAddress,
  lookupAll,
  parseHttpUrl,
  validateAndResolve,
};
