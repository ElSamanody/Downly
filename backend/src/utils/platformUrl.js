const { validateAndResolve, SafeUrlError } = require("./safeUrl");
const { MediaError } = require("./mediaErrors");

const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_EXTRACTOR_KEYS = Object.freeze(["youtube"]);
const YOUTUBE_THUMBNAIL_HOSTS = ["ytimg.com", "ggpht.com"];

function extractYouTubeMediaId(url) {
  const hostname = url.hostname.toLowerCase();
  let match;

  if (hostname === "youtu.be") {
    match = url.pathname.match(/^\/([A-Za-z0-9_-]{11})\/?$/);
  } else if (url.pathname === "/watch") {
    match = [null, url.searchParams.get("v")];
  } else {
    match = url.pathname.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})\/?$/);
  }

  const mediaId = match && match[1];
  return typeof mediaId === "string" && YOUTUBE_VIDEO_ID_PATTERN.test(mediaId)
    ? mediaId
    : null;
}

function isYouTubeThumbnail(value) {
  if (typeof value !== "string" || value.length > 2048) {
    return false;
  }

  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const trustedHost = YOUTUBE_THUMBNAIL_HOSTS.some(
      (host) => hostname === host || hostname.endsWith(`.${host}`)
    );
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      trustedHost
    );
  } catch {
    return false;
  }
}

const YOUTUBE_ADAPTER = Object.freeze({
  name: "YouTube",
  acceptedHostnames: Object.freeze([
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
  ]),
  acceptedExtractorKeys: YOUTUBE_EXTRACTOR_KEYS,
  validateUrl: extractYouTubeMediaId,
  canonicalizeUrl(_url, mediaId) {
    return `https://www.youtube.com/watch?v=${mediaId}`;
  },
  validateMediaIdentity(info, expectedMediaId) {
    return Boolean(
      info &&
        typeof info === "object" &&
        !Array.isArray(info) &&
        typeof info.extractor_key === "string" &&
        YOUTUBE_EXTRACTOR_KEYS.includes(info.extractor_key.toLowerCase()) &&
        typeof expectedMediaId === "string" &&
        info.id === expectedMediaId
    );
  },
  validateThumbnail: isYouTubeThumbnail,
});

const PLATFORM_ADAPTERS = new Map([[YOUTUBE_ADAPTER.name, YOUTUBE_ADAPTER]]);
const ADAPTER_BY_HOSTNAME = new Map(
  YOUTUBE_ADAPTER.acceptedHostnames.map((hostname) => [hostname, YOUTUBE_ADAPTER])
);

function getPlatformAdapter(platform) {
  return typeof platform === "string" ? PLATFORM_ADAPTERS.get(platform) || null : null;
}

function identifyPlatformUrl(input) {
  if (typeof input !== "string" || input.length === 0 || input.length > 2048) {
    return null;
  }

  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }

  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port
  ) {
    return null;
  }

  const adapter = ADAPTER_BY_HOSTNAME.get(url.hostname.toLowerCase());
  if (!adapter) {
    return null;
  }

  const mediaId = adapter.validateUrl(url);
  if (!mediaId) {
    return null;
  }

  return {
    platform: adapter.name,
    mediaId,
    url: adapter.canonicalizeUrl(url, mediaId),
  };
}

function validateYouTubeUrl(input) {
  if (typeof input !== "string" || input.length === 0 || input.length > 2048) {
    throw new MediaError("INVALID_URL", "Provide a valid YouTube video URL.");
  }

  let url;
  try {
    url = new URL(input);
  } catch {
    throw new MediaError("INVALID_URL", "Provide a valid YouTube video URL.");
  }

  const hostname = url.hostname.toLowerCase();
  const adapter = ADAPTER_BY_HOSTNAME.get(hostname);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !adapter ||
    adapter.name !== "YouTube"
  ) {
    throw new MediaError("UNSUPPORTED_URL", "Only public YouTube video URLs are supported.");
  }

  const mediaId = adapter.validateUrl(url);
  if (!mediaId) {
    throw new MediaError("UNSUPPORTED_URL", "Only public YouTube video URLs are supported.");
  }

  return {
    videoId: mediaId,
    url: adapter.canonicalizeUrl(url, mediaId),
  };
}

async function validatePlatformUrl(input, options = {}) {
  const identified = identifyPlatformUrl(input);
  if (!identified) {
    throw new SafeUrlError("UNSUPPORTED_URL", "This platform URL is not supported.");
  }

  const resolved = await validateAndResolve(identified.url, undefined, options);
  return {
    platform: identified.platform,
    mediaId: identified.mediaId,
    url: resolved.url,
    hostname: resolved.hostname,
    address: resolved.address,
    family: resolved.family,
  };
}

module.exports = {
  getPlatformAdapter,
  identifyPlatformUrl,
  validatePlatformUrl,
  validateYouTubeUrl,
};
