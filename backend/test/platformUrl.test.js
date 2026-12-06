const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getPlatformAdapter,
  identifyPlatformUrl,
  validateMediaUrl,
  validatePlatformUrl,
} = require("../src/utils/platformUrl");
const { SafeUrlError } = require("../src/utils/safeUrl");

const VIDEO_ID = "BaW_jenozKc";
const CANONICAL_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;

test("registers YouTube with explicit hosts, extractor keys, and identity validation", () => {
  const adapter = getPlatformAdapter("YouTube");
  assert.ok(adapter);
  assert.deepEqual(adapter.acceptedHostnames, [
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
  ]);
  assert.deepEqual(adapter.acceptedExtractorKeys, ["youtube"]);
  assert.ok(getPlatformAdapter("TikTok"));
  assert.ok(getPlatformAdapter("Instagram"));
  assert.ok(getPlatformAdapter("Facebook"));
  assert.ok(getPlatformAdapter("X"));

  assert.equal(
    adapter.validateMediaIdentity(
      { extractor_key: "Youtube", id: VIDEO_ID },
      VIDEO_ID
    ),
    true
  );
  for (const info of [
    { extractor_key: "Facebook", id: VIDEO_ID },
    { extractor_key: "Youtube", id: "another-video" },
    { extractor_key: "Youtube" },
    null,
    [],
  ]) {
    assert.equal(adapter.validateMediaIdentity(info, VIDEO_ID), false);
  }
});

test("validates and canonicalizes TikTok video URLs and rejects short links", () => {
  const adapter = getPlatformAdapter("TikTok");
  assert.deepEqual(adapter.acceptedHostnames, ["tiktok.com", "www.tiktok.com", "m.tiktok.com"]);
  assert.deepEqual(adapter.acceptedExtractorKeys, ["tiktok"]);
  for (const host of adapter.acceptedHostnames) {
    assert.deepEqual(
      identifyPlatformUrl(`https://${host}/@sample.user/video/6742501081818877190?lang=en`),
      {
        platform: "TikTok",
        mediaId: "6742501081818877190",
        url: "https://www.tiktok.com/@sample.user/video/6742501081818877190",
      }
    );
  }
  for (const url of [
    "https://www.tiktok.com/@user",
    "https://www.tiktok.com/@user/video/not-a-number",
    "https://www.tiktok.com/@user/photo/123456789",
    "https://www.tiktok.com.evil.test/@user/video/123456789",
    "https://vm.tiktok.com/ZMxyz/",
    "https://vt.tiktok.com/ZMxyz/",
  ]) {
    assert.equal(identifyPlatformUrl(url), null, url);
  }
  assert.equal(
    adapter.validateMediaIdentity(
      { extractor_key: "TikTok", id: "6742501081818877190" },
      "6742501081818877190"
    ),
    true
  );
  assert.equal(
    adapter.validateMediaIdentity({ extractor_key: "Generic", id: "6742501081818877190" }, "6742501081818877190"),
    false
  );
  assert.equal(
    adapter.validateMediaIdentity({ extractor_key: "TikTok", id: "123456789" }, "6742501081818877190"),
    false
  );
});

test("validates and canonicalizes Instagram video paths and rejects unsupported paths", () => {
  const adapter = getPlatformAdapter("Instagram");
  assert.deepEqual(adapter.acceptedHostnames, ["instagram.com", "www.instagram.com"]);
  assert.deepEqual(adapter.acceptedExtractorKeys, ["instagram"]);
  for (const pathname of ["/p/Chunk8-jurw/", "/reel/Chunk8-jurw", "/reels/Chunk8-jurw/", "/tv/Chunk8-jurw"]) {
    assert.deepEqual(identifyPlatformUrl(`https://www.instagram.com${pathname}?igsh=abc`), {
      platform: "Instagram",
      mediaId: "Chunk8-jurw",
      url: `https://www.instagram.com/${pathname.split("/")[1]}/Chunk8-jurw/`,
    });
  }
  for (const url of [
    "https://instagram.com/",
    "https://instagram.com/stories/user/123",
    "https://instagram.com/reel/invalid%2Fsegment/",
    "https://instagram.com.evil.test/p/Chunk8-jurw/",
    "https://instagr.am/p/Chunk8-jurw/",
  ]) {
    assert.equal(identifyPlatformUrl(url), null, url);
  }
  assert.equal(
    adapter.validateMediaIdentity({ extractor_key: "Instagram", id: "Chunk8-jurw" }, "Chunk8-jurw"),
    true
  );
  assert.equal(
    adapter.validateMediaIdentity({ extractor_key: "Instagram", id: "another" }, "Chunk8-jurw"),
    false
  );
});

test("validates Facebook video and share paths while rejecting redirect-only links", () => {
  const adapter = getPlatformAdapter("Facebook");
  assert.deepEqual(adapter.acceptedHostnames, [
    "facebook.com",
    "www.facebook.com",
    "m.facebook.com",
    "web.facebook.com",
  ]);
  assert.deepEqual(adapter.acceptedExtractorKeys, ["facebook"]);
  const supported = [
    ["https://facebook.com/watch/?v=10155529876156509", "10155529876156509", "https://www.facebook.com/watch/?v=10155529876156509"],
    ["https://m.facebook.com/watch?v=10155529876156509", "10155529876156509", "https://www.facebook.com/watch/?v=10155529876156509"],
    ["https://www.facebook.com/reel/10155529876156509/", "10155529876156509", "https://www.facebook.com/reel/10155529876156509/"],
    ["https://web.facebook.com/cnn/videos/10155529876156509/", "10155529876156509", "https://www.facebook.com/cnn/videos/10155529876156509/"],
    ["https://www.facebook.com/share/v/pfbid0abc123/", "pfbid0abc123", "https://www.facebook.com/share/v/pfbid0abc123/"],
    ["https://www.facebook.com/share/r/abc_DEF-123/", "abc_DEF-123", "https://www.facebook.com/share/r/abc_DEF-123/"],
  ];
  for (const [url, mediaId, canonicalUrl] of supported) {
    assert.deepEqual(identifyPlatformUrl(url), { platform: "Facebook", mediaId, url: canonicalUrl });
  }
  for (const url of [
    "https://facebook.com/watch?v=abc",
    "https://facebook.com/user/videos/not-a-number",
    "https://facebook.com/stories/user/123",
    "https://facebook.com.evil.test/watch/?v=10155529876156509",
    "https://fb.watch/abc123/",
  ]) {
    assert.equal(identifyPlatformUrl(url), null, url);
  }
  assert.equal(
    adapter.validateMediaIdentity({ extractor_key: "Facebook", id: "123456789" }, "pfbid0abc123"),
    true
  );
  assert.equal(
    adapter.validateMediaIdentity({ extractor_key: "Generic", id: "123456789" }, "pfbid0abc123"),
    false
  );
  assert.equal(
    adapter.validateMediaIdentity({ extractor_key: "Facebook", id: "123456789" }, "987654321"),
    false
  );
});

test("validates and canonicalizes X statuses and rejects t.co links", () => {
  const adapter = getPlatformAdapter("X");
  assert.deepEqual(adapter.acceptedHostnames, [
    "x.com",
    "www.x.com",
    "twitter.com",
    "www.twitter.com",
    "mobile.twitter.com",
  ]);
  assert.deepEqual(adapter.acceptedExtractorKeys, ["twitter"]);
  for (const host of adapter.acceptedHostnames) {
    assert.deepEqual(identifyPlatformUrl(`https://${host}/SpaceX/status/2077785645645209727?foo=bar`), {
      platform: "X",
      mediaId: "2077785645645209727",
      url: "https://x.com/i/status/2077785645645209727",
    });
  }
  for (const url of [
    "https://x.com/",
    "https://x.com/user/status/not-a-number",
    "https://x.com.evil.test/user/status/2077785645645209727",
    "https://t.co/abc123",
    "https://mobile.x.com/user/status/2077785645645209727",
  ]) {
    assert.equal(identifyPlatformUrl(url), null, url);
  }
  assert.equal(
    adapter.validateMediaIdentity(
      { extractor_key: "Twitter", id: "1577855447914409984" },
      "1577855540407197696"
    ),
    true
  );
  assert.equal(
    adapter.validateMediaIdentity(
      { extractor_key: "Twitter", id: "1577855447914409984" },
      "1577855540407197696"
    ),
    true
  );
  assert.equal(
    adapter.validateMediaIdentity(
      { extractor_key: "TwitterBroadcast", id: "1MKgNNXAZdmxL" },
      "2077785645645209727"
    ),
    false
  );
  assert.equal(
    adapter.validateMediaIdentity(
      { extractor_key: "Generic", id: "1MKgNNXAZdmxL" },
      "2077785645645209727"
    ),
    false
  );
});

test("accepts existing YouTube URL forms and canonicalizes them", () => {
  const acceptedUrls = [
    `https://youtube.com/watch?v=${VIDEO_ID}`,
    `https://www.youtube.com/watch?v=${VIDEO_ID}&list=playlist#t=10`,
    `http://m.youtube.com/shorts/${VIDEO_ID}`,
    `https://music.youtube.com/live/${VIDEO_ID}/`,
    `https://youtu.be/${VIDEO_ID}/`,
    `https://www.youtube.com/embed/${VIDEO_ID}`,
    `https://www.youtube.com:443/watch?v=${VIDEO_ID}`,
    `http://youtu.be:80/${VIDEO_ID}`,
  ];

  for (const url of acceptedUrls) {
    assert.deepEqual(identifyPlatformUrl(url), {
      platform: "YouTube",
      mediaId: VIDEO_ID,
      url: CANONICAL_URL,
    });
  }
});

test("rejects malformed, unsupported-protocol, credentialed, and nonstandard-port URLs", () => {
  for (const url of [
    "",
    "not a URL",
    "x".repeat(2049),
    `ftp://youtube.com/watch?v=${VIDEO_ID}`,
    `file:///youtube.com/watch?v=${VIDEO_ID}`,
    `https://user:pass@youtube.com/watch?v=${VIDEO_ID}`,
    `https://youtube.com:8443/watch?v=${VIDEO_ID}`,
    `http://youtube.com:443/watch?v=${VIDEO_ID}`,
  ]) {
    assert.equal(identifyPlatformUrl(url), null, url);
  }
  assert.equal(identifyPlatformUrl(null), null);
});

test("rejects spoofed, unregistered, or unapproved YouTube hostnames", () => {
  for (const url of [
    `https://youtube.com.evil.test/watch?v=${VIDEO_ID}`,
    `https://evil-youtube.com/watch?v=${VIDEO_ID}`,
    `https://www.youtube.com.evil.test/watch?v=${VIDEO_ID}`,
    `https://evil.www.youtube.com/watch?v=${VIDEO_ID}`,
    `https://youtube.com./watch?v=${VIDEO_ID}`,
    `https://facebook.com/watch?v=${VIDEO_ID}`,
  ]) {
    assert.equal(identifyPlatformUrl(url), null, url);
  }
});

test("rejects YouTube paths that do not identify a supported video", () => {
  for (const url of [
    "https://www.youtube.com/",
    "https://www.youtube.com/playlist?list=PL123",
    `https://www.youtube.com/watch/?v=${VIDEO_ID}`,
    "https://www.youtube.com/watch",
    "https://www.youtube.com/watch?v=short",
    `https://www.youtube.com/shorts/${VIDEO_ID}/extra`,
    `https://youtu.be/${VIDEO_ID}/extra`,
    "https://youtu.be/short",
  ]) {
    assert.equal(identifyPlatformUrl(url), null, url);
  }
});

test("applies the YouTube thumbnail host policy", () => {
  const validateThumbnail = getPlatformAdapter("YouTube").validateThumbnail;
  for (const url of [
    "https://i.ytimg.com/vi/example/default.jpg",
    "https://ytimg.com/example.jpg",
    "https://lh3.ggpht.com/example.jpg",
    null,
  ]) {
    if (url === null) {
      assert.equal(validateThumbnail(url), false);
    } else {
      assert.equal(validateThumbnail(url), true, url);
    }
  }

  for (const url of [
    "http://i.ytimg.com/example.jpg",
    "https://user@i.ytimg.com/example.jpg",
    "https://i.ytimg.com:8443/example.jpg",
    "https://ytimg.com.evil.test/example.jpg",
    "https://evil-ytimg.com/example.jpg",
    "https://googlevideo.com/example.jpg",
    `https://i.ytimg.com/${"x".repeat(2049)}`,
  ]) {
    assert.equal(validateThumbnail(url), false, url);
  }
});

test("applies adapter-specific HTTPS thumbnail host allowlists", () => {
  const cases = [
    ["TikTok", "https://p16-sign.tiktokcdn-us.com/example.jpg", "https://ibyteimg.com/example.jpg", "https://fbcdn.net/example.jpg"],
    ["Instagram", "https://scontent.cdninstagram.com/example.jpg", "https://scontent.fbcdn.net/example.jpg", "https://tiktokcdn.com/example.jpg"],
    ["Facebook", "https://scontent.fbcdn.net/example.jpg", "https://fbcdn.net/example.jpg", "https://twimg.com/example.jpg"],
    ["X", "https://pbs.twimg.com/example.jpg", "https://twimg.com/example.jpg", "https://fbcdn.net/example.jpg"],
  ];
  for (const [platform, allowed, allowedRoot, rejected] of cases) {
    const validateThumbnail = getPlatformAdapter(platform).validateThumbnail;
    assert.equal(validateThumbnail(allowed), true, `${platform}: ${allowed}`);
    assert.equal(validateThumbnail(allowedRoot), true, `${platform}: ${allowedRoot}`);
    for (const unsafe of [
      rejected,
      rejected.replace("https:", "http:"),
      `https://user@${new URL(allowed).hostname}/example.jpg`,
      `https://${new URL(allowed).hostname}:8443/example.jpg`,
    ]) {
      assert.equal(validateThumbnail(unsafe), false, `${platform}: ${unsafe}`);
    }
  }
});

test("generic URL validation returns platform identity and a stable unsupported-link error", () => {
  assert.deepEqual(validateMediaUrl(`https://youtu.be/${VIDEO_ID}`), {
    platform: "YouTube",
    mediaId: VIDEO_ID,
    url: CANONICAL_URL,
  });
  assert.throws(
    () => validateMediaUrl("https://fb.watch/abc"),
    {
      code: "UNSUPPORTED_URL",
      message: "This link is not supported. Supported: YouTube, TikTok, Instagram, Facebook, X.",
    }
  );
});

test("validates the canonical URL through safe DNS resolution", async () => {
  let lookupHostname;
  const resolved = await validatePlatformUrl(
    `https://youtu.be/${VIDEO_ID}`,
    {
      lookup: async (hostname, options) => {
        lookupHostname = hostname;
        assert.deepEqual(options, { all: true, verbatim: true });
        return [{ address: "93.184.216.34", family: 4 }];
      },
    }
  );

  assert.equal(lookupHostname, "www.youtube.com");
  assert.equal(resolved.platform, "YouTube");
  assert.equal(resolved.mediaId, VIDEO_ID);
  assert.equal(resolved.url.toString(), CANONICAL_URL);
  assert.equal(resolved.address, "93.184.216.34");
  assert.equal(resolved.family, 4);
});

test("does not perform DNS resolution for unsupported platform URLs", async () => {
  let lookupCalled = false;
  await assert.rejects(
    validatePlatformUrl(    "https://fb.watch/abc", {
      lookup: async () => {
        lookupCalled = true;
        return [{ address: "93.184.216.34", family: 4 }];
      },
    }),
    (error) => error instanceof SafeUrlError && error.code === "UNSUPPORTED_URL"
  );
  assert.equal(lookupCalled, false);
});
