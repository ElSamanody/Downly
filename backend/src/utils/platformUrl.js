const { validateAndResolve, SafeUrlError } = require("./safeUrl");
const { MediaError } = require("./mediaErrors");

const SUPPORTED_PLATFORM_MESSAGE =
  "This link is not supported. Supported: YouTube, TikTok, Instagram, Facebook, X.";
const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const TIKTOK_ID_PATTERN = /^\d{5,32}$/;
const INSTAGRAM_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const FACEBOOK_ID_PATTERN = /^(?:\d{5,32}|pfbid[A-Za-z0-9]{5,128})$/i;
const X_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function isTrustedThumbnail(value, trustedHosts) {
  if (typeof value !== "string" || value.length > 2048) {
    return false;
  }

  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const trustedHost = trustedHosts.some(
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

function validateIdentity(info, acceptedExtractorKeys, idPattern, expectedMediaId, allowMismatch) {
  return Boolean(
    info &&
      typeof info === "object" &&
      !Array.isArray(info) &&
      typeof info.extractor_key === "string" &&
      acceptedExtractorKeys.includes(info.extractor_key.toLowerCase()) &&
      typeof info.id === "string" &&
      idPattern.test(info.id) &&
      (info.id === expectedMediaId || allowMismatch)
  );
}

const YOUTUBE_EXTRACTOR_KEYS = Object.freeze(["youtube"]);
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
  validateUrl(url) {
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
  },
  canonicalizeUrl(_url, mediaId) {
    return `https://www.youtube.com/watch?v=${mediaId}`;
  },
  validateMediaIdentity(info, expectedMediaId) {
    return validateIdentity(
      info,
      YOUTUBE_EXTRACTOR_KEYS,
      YOUTUBE_VIDEO_ID_PATTERN,
      expectedMediaId,
      false
    );
  },
  validateThumbnail(value) {
    return isTrustedThumbnail(value, ["ytimg.com", "ggpht.com"]);
  },
});

const TIKTOK_EXTRACTOR_KEYS = Object.freeze(["tiktok"]);
const TIKTOK_ADAPTER = Object.freeze({
  name: "TikTok",
  acceptedHostnames: Object.freeze(["tiktok.com", "www.tiktok.com", "m.tiktok.com"]),
  acceptedExtractorKeys: TIKTOK_EXTRACTOR_KEYS,
  validateUrl(url) {
    const match = url.pathname.match(/^\/@([A-Za-z0-9._]{1,24})\/video\/(\d{5,32})\/?$/);
    return match ? match[2] : null;
  },
  canonicalizeUrl(url, mediaId) {
    const match = url.pathname.match(/^\/@([A-Za-z0-9._]{1,24})\/video\//);
    return `https://www.tiktok.com/@${match[1]}/video/${mediaId}`;
  },
  validateMediaIdentity(info, expectedMediaId) {
    return validateIdentity(
      info,
      TIKTOK_EXTRACTOR_KEYS,
      TIKTOK_ID_PATTERN,
      expectedMediaId,
      false
    );
  },
  validateThumbnail(value) {
    return isTrustedThumbnail(value, [
      "tiktokcdn.com",
      "tiktokcdn-us.com",
      "tiktokcdn-eu.com",
      "ibyteimg.com",
    ]);
  },
});

const INSTAGRAM_EXTRACTOR_KEYS = Object.freeze(["instagram"]);
const INSTAGRAM_ADAPTER = Object.freeze({
  name: "Instagram",
  acceptedHostnames: Object.freeze(["instagram.com", "www.instagram.com"]),
  acceptedExtractorKeys: INSTAGRAM_EXTRACTOR_KEYS,
  validateUrl(url) {
    const match = url.pathname.match(/^\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{1,64})\/?$/);
    return match ? match[1] : null;
  },
  canonicalizeUrl(url, mediaId) {
    const match = url.pathname.match(/^\/(p|reel|reels|tv)\//);
    return `https://www.instagram.com/${match[1]}/${mediaId}/`;
  },
  validateMediaIdentity(info, expectedMediaId) {
    return validateIdentity(
      info,
      INSTAGRAM_EXTRACTOR_KEYS,
      INSTAGRAM_ID_PATTERN,
      expectedMediaId,
      false
    );
  },
  validateThumbnail(value) {
    return isTrustedThumbnail(value, ["cdninstagram.com", "fbcdn.net"]);
  },
});

const FACEBOOK_EXTRACTOR_KEYS = Object.freeze(["facebook"]);
const FACEBOOK_ADAPTER = Object.freeze({
  name: "Facebook",
  acceptedHostnames: Object.freeze([
    "facebook.com",
    "www.facebook.com",
    "m.facebook.com",
    "web.facebook.com",
  ]),
  acceptedExtractorKeys: FACEBOOK_EXTRACTOR_KEYS,
  validateUrl(url) {
    let match;
    if (/^\/watch\/?$/.test(url.pathname)) {
      const ids = url.searchParams.getAll("v");
      return ids.length === 1 && /^\d{5,32}$/.test(ids[0]) ? ids[0] : null;
    }
    match = url.pathname.match(/^\/reel\/(\d{5,32})\/?$/);
    if (match) {
      return match[1];
    }
    match = url.pathname.match(/^\/[A-Za-z0-9._-]{1,100}\/videos\/(\d{5,32})\/?$/);
    if (match) {
      return match[1];
    }
    match = url.pathname.match(/^\/share\/(?:v|r)\/([A-Za-z0-9_-]{1,128})\/?$/);
    return match ? match[1] : null;
  },
  canonicalizeUrl(url, mediaId) {
    if (/^\/watch\/?$/.test(url.pathname)) {
      return `https://www.facebook.com/watch/?v=${mediaId}`;
    }
    const match = url.pathname.match(/^\/(reel|share\/v|share\/r)\//);
    if (match) {
      return `https://www.facebook.com/${match[1]}/${mediaId}/`;
    }
    const pageMatch = url.pathname.match(/^\/([A-Za-z0-9._-]{1,100})\/videos\//);
    return `https://www.facebook.com/${pageMatch[1]}/videos/${mediaId}/`;
  },
  validateMediaIdentity(info, expectedMediaId) {
    const isShareCode = typeof expectedMediaId === "string" && !/^\d+$/.test(expectedMediaId);
    return validateIdentity(
      info,
      FACEBOOK_EXTRACTOR_KEYS,
      FACEBOOK_ID_PATTERN,
      expectedMediaId,
      isShareCode
    );
  },
  validateThumbnail(value) {
    return isTrustedThumbnail(value, ["fbcdn.net"]);
  },
});

const X_EXTRACTOR_KEYS = Object.freeze(["twitter"]);
const X_ADAPTER = Object.freeze({
  name: "X",
  acceptedHostnames: Object.freeze([
    "x.com",
    "www.x.com",
    "twitter.com",
    "www.twitter.com",
    "mobile.twitter.com",
  ]),
  acceptedExtractorKeys: X_EXTRACTOR_KEYS,
  validateUrl(url) {
    const match = url.pathname.match(/^\/[A-Za-z0-9_]{1,15}\/status\/(\d{5,32})\/?$/);
    return match ? match[1] : null;
  },
  canonicalizeUrl(_url, mediaId) {
    return `https://x.com/i/status/${mediaId}`;
  },
  validateMediaIdentity(info, expectedMediaId) {
    return validateIdentity(
      info,
      X_EXTRACTOR_KEYS,
      X_ID_PATTERN,
      expectedMediaId,
      true
    );
  },
  validateThumbnail(value) {
    return isTrustedThumbnail(value, ["twimg.com"]);
  },
});

const PLATFORM_ADAPTER_LIST = [
  YOUTUBE_ADAPTER,
  TIKTOK_ADAPTER,
  INSTAGRAM_ADAPTER,
  FACEBOOK_ADAPTER,
  X_ADAPTER,
];
const PLATFORM_ADAPTERS = new Map(
  PLATFORM_ADAPTER_LIST.map((adapter) => [adapter.name, adapter])
);
const ADAPTER_BY_HOSTNAME = new Map(
  PLATFORM_ADAPTER_LIST.flatMap((adapter) =>
    adapter.acceptedHostnames.map((hostname) => [hostname, adapter])
  )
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

function validateMediaUrl(input) {
  const identified = identifyPlatformUrl(input);
  if (!identified) {
    throw new MediaError("UNSUPPORTED_URL", SUPPORTED_PLATFORM_MESSAGE);
  }
  return identified;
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
  validateMediaUrl,
  validatePlatformUrl,
};
