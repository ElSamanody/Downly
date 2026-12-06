const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getPlatformAdapter,
  identifyPlatformUrl,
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
  assert.equal(getPlatformAdapter("Facebook"), null);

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
    validatePlatformUrl("https://facebook.com/watch/123", {
      lookup: async () => {
        lookupCalled = true;
        return [{ address: "93.184.216.34", family: 4 }];
      },
    }),
    (error) => error instanceof SafeUrlError && error.code === "UNSUPPORTED_URL"
  );
  assert.equal(lookupCalled, false);
});
