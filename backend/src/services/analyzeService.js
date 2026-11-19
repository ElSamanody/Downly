
const platforms = [
  {
    name: "YouTube",
    domains: ["youtube.com", "youtu.be"],
    checkVideo: (url) => {
      const host = url.hostname.toLowerCase();
      const path = url.pathname.replace(/\/+$/, "");

      if (host === "youtu.be") {
        return path.length > 1;
      }

      if (path === "/watch") {
        return Boolean(url.searchParams.get("v"));
      }

      return /^\/(shorts|live|embed)\/[^/]+/.test(path);
    },
  },
  {
    name: "Facebook",
    domains: ["facebook.com", "fb.watch"],
    checkVideo: (url) => {
      const host = url.hostname.toLowerCase();
      const path = url.pathname.replace(/\/+$/, "");

      if (host === "fb.watch") {
        return path.length > 1;
      }

      if (path === "/watch") {
        return Boolean(url.searchParams.get("v"));
      }

      return (
        /^\/[^/]+\/videos\/[^/]+/.test(path) ||
        /^\/reel\/[^/]+/.test(path) ||
        /^\/share\/v\/[^/]+/.test(path)
      );
    },
  },
  {
    name: "TikTok",
    domains: ["tiktok.com"],
    checkVideo: (url) =>
      /^\/@[^/]+\/video\/\d+/.test(url.pathname),
  },
  {
    name: "Instagram",
    domains: ["instagram.com"],
    checkVideo: (url) =>
      /^\/(p|reel|tv)\/[^/]+/.test(url.pathname),
  },
  {
    name: "X (Twitter)",
    domains: ["x.com", "twitter.com"],
    checkVideo: (url) =>
      /^\/[^/]+\/status\/\d+/.test(url.pathname),
  },
  {
    name: "Vimeo",
    domains: ["vimeo.com"],
    checkVideo: (url) =>
      /^\/\d+/.test(url.pathname),
  },
  {
    name: "Reddit",
    domains: ["reddit.com", "redd.it"],
    checkVideo: (url) => {
      const host = url.hostname.toLowerCase();

      if (host === "redd.it") {
        return /^\/[a-zA-Z0-9]+/.test(url.pathname);
      }

      return /^\/r\/[^/]+\/comments\/[^/]+/.test(url.pathname);
    },
  },
  { name: "Twitch", domains: ["twitch.tv"] },
  { name: "Dailymotion", domains: ["dailymotion.com", "dai.ly"] },
  { name: "Pinterest", domains: ["pinterest.com", "pin.it"] },
  { name: "SoundCloud", domains: ["soundcloud.com"] },
];

function analyzeUrl(input) {
  let parsedUrl;

  try {
    parsedUrl = new URL(input);
  } catch {
    return {
      valid: false,
      platform: null,
      contentType: null,
      message: "Invalid URL format",
    };
  }

  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    return {
      valid: false,
      platform: null,
      contentType: null,
      message: "Only HTTP and HTTPS URLs are allowed",
    };
  }

  if (parsedUrl.username || parsedUrl.password) {
    return {
      valid: false,
      platform: null,
      contentType: null,
      message: "URLs containing credentials are not allowed",
    };
  }

  const hostname = parsedUrl.hostname.toLowerCase().replace(/\.$/, "");

  const matchedPlatform = platforms.find((platform) =>
    platform.domains.some(
      (domain) =>
        hostname === domain || hostname.endsWith(`.${domain}`)
    )
  );

  if (!matchedPlatform) {
    return {
      valid: true,
      platform: null,
      contentType: null,
      message: "Unsupported platform",
    };
  }

  if (!matchedPlatform.checkVideo) {
    return {
      valid: true,
      platform: matchedPlatform.name,
      contentType: "unknown",
      message: "Video link validation is not available yet",
    };
  }

  const isVideo = matchedPlatform.checkVideo(parsedUrl);

  return {
    valid: true,
    platform: matchedPlatform.name,
    contentType: isVideo ? "video" : "page",
    message: isVideo
      ? "Video link detected"
      : "This is a platform page, not a recognized video link",
  };
}

module.exports = { analyzeUrl };
