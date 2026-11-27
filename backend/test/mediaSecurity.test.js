const test = require("node:test");
const assert = require("node:assert/strict");
const dns = require("node:dns").promises;
const { validateAndResolve, isPublicAddress, SafeUrlError } = require("../src/utils/safeUrl");

test("rejects private, loopback, and link-local destinations", async () => {
  for (const url of [
    "http://127.0.0.1/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.0.1/",
    "http://169.254.169.254/",
    "http://[::1]/",
    "http://[fe80::1]/",
    "http://[fc00::1]/",
    "http://[ff02::1]/",
    "http://[2001:db8::1]/",
    "http://localhost/",
    "http://service.localhost/",
  ]) {
    await assert.rejects(validateAndResolve(url), SafeUrlError, url);
  }
});

test("rejects non-HTTP protocols and disallowed ports", async () => {
  await assert.rejects(validateAndResolve("file:///etc/passwd"), SafeUrlError);
  await assert.rejects(validateAndResolve("http://8.8.8.8:8080/"), SafeUrlError);
  await assert.rejects(validateAndResolve("https://user:secret@8.8.8.8/"), SafeUrlError);
  assert.equal((await validateAndResolve("https://8.8.8.8:443/")).family, 4);
});

test("classifies public and special-purpose IP ranges", () => {
  for (const address of [
    "198.18.0.0",
    "198.18.0.1",
    "198.19.255.255",
    "0.0.0.0",
    "100.64.0.1",
    "192.0.0.1",
    "192.0.0.8",
    "192.0.2.1",
    "192.88.99.1",
    "192.88.99.3",
    "192.88.99.255",
    "198.51.100.1",
    "203.0.113.1",
    "240.0.0.1",
    "255.255.255.255",
    "2001:2::1",
    "2001:10::1",
    "2001:db8::1",
    "2002::1",
    "3fff::1",
    "5f00::1",
    "64:ff9b:1::1",
    "100::1",
    "100:0:0:1::1",
    "fec0::1",
    "::ffff:198.18.0.1",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }

  for (const address of [
    "192.0.0.9",
    "192.0.0.10",
    "192.88.99.2",
    "192.31.196.1",
    "192.52.193.1",
    "192.175.48.1",
    "2001:1::1",
    "2001:1::2",
    "2001:1::3",
    "2001:3::1",
    "2001:4:112::1",
    "2001:20::1",
    "2001:30::1",
    "64:ff9b::808:808",
  ]) {
    assert.equal(isPublicAddress(address), true, address);
  }

  assert.equal(isPublicAddress("8.8.8.8"), true);
  assert.equal(isPublicAddress("1.1.1.1"), true);
  assert.equal(isPublicAddress("127.0.0.1"), false);
  assert.equal(isPublicAddress("169.254.169.254"), false);
  assert.equal(isPublicAddress("224.0.0.1"), false);
  assert.equal(isPublicAddress("255.255.255.255"), false);
  assert.equal(isPublicAddress("240.0.0.1"), false);
  assert.equal(isPublicAddress("192.0.2.1"), false);
  assert.equal(isPublicAddress("::ffff:127.0.0.1"), false);
  assert.equal(isPublicAddress("::ffff:8.8.8.8"), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
  assert.equal(isPublicAddress("2001:4860:4860::8888"), true);
  assert.equal(isPublicAddress("64:ff9b::a00:1"), false);
});

test("allows only the globally reachable 192.88.99.2 relay exception", () => {
  assert.equal(isPublicAddress("192.88.99.2"), true);
  for (const address of ["192.88.99.0", "192.88.99.1", "192.88.99.3", "192.88.99.255"]) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test("pins a public IP literal without performing DNS resolution", async () => {
  const target = await validateAndResolve("https://8.8.8.8/");
  assert.equal(target.address, "8.8.8.8");
  assert.equal(target.family, 4);
});

test("rejects DNS lookup failures and any mixed public/private answers", async (t) => {
  t.mock.method(dns, "lookup", async () => {
    const error = new Error("name lookup failed");
    error.code = "ENOTFOUND";
    throw error;
  });
  await assert.rejects(
    validateAndResolve("https://media.test/"),
    (error) => error instanceof SafeUrlError && error.code === "UNSAFE_URL"
  );

  t.mock.restoreAll();
  t.mock.method(dns, "lookup", async () => [
    { address: "8.8.8.8", family: 4 },
    { address: "10.0.0.8", family: 4 },
  ]);
  await assert.rejects(
    validateAndResolve("https://media.test/"),
    (error) => error instanceof SafeUrlError && error.code === "UNSAFE_URL"
  );
});

test("rejects DNS answers mixing public addresses with IANA non-global ranges", async (t) => {
  for (const address of ["198.18.0.1", "2001:2::1"]) {
    t.mock.method(dns, "lookup", async () => [
      { address: "8.8.8.8", family: 4 },
      { address, family: address.includes(":") ? 6 : 4 },
    ]);
    await assert.rejects(
      validateAndResolve("https://media.test/"),
      (error) => error instanceof SafeUrlError && error.code === "UNSAFE_URL"
    );
    t.mock.restoreAll();
  }
});

test("times out DNS validation without accepting an unverified destination", async (t) => {
  t.mock.method(dns, "lookup", () => new Promise(() => {}));
  await assert.rejects(
    validateAndResolve("https://media.test/", undefined, { timeoutMs: 5 }),
    (error) => error instanceof SafeUrlError && error.code === "DNS_TIMEOUT"
  );
});

test("validates every DNS answer and returns a pinned public address", async (t) => {
  t.mock.method(dns, "lookup", async () => [
    { address: "8.8.8.8", family: 4 },
    { address: "1.1.1.1", family: 4 },
  ]);
  const target = await validateAndResolve("https://media.test/");
  assert.equal(target.address, "8.8.8.8");
  assert.equal(target.family, 4);
});
