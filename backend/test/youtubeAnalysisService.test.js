const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ANALYSIS_TTL_MS,
  createAnalysis,
  expireAnalyses,
  getAnalysis,
  getAnalysisMediaUrl,
  normalizeYtDlpInfo,
  resolveFormatSelection,
} = require("../src/services/youtubeAnalysisService");
const { validateMediaUrl } = require("../src/utils/platformUrl");

const VIDEO_ID = "BaW_jenozKc";

function createInfo(overrides = {}) {
  return {
    extractor_key: "Youtube",
    id: VIDEO_ID,
    title: "Example\n Video",
    thumbnail: `https://i.ytimg.com/vi/${VIDEO_ID}/hqdefault.jpg`,
    duration: 125,
    formats: [
      {
        format_id: "137",
        height: 1080,
        vcodec: "avc1.640028",
        acodec: "none",
        tbr: 4000,
        fps: 30,
      },
      {
        format_id: "248",
        height: 1080,
        vcodec: "vp9",
        acodec: "none",
        tbr: 3900,
        fps: 30,
      },
      {
        format_id: "22",
        height: 720,
        vcodec: "avc1",
        acodec: "mp4a.40.2",
        tbr: 2000,
      },
      {
        format_id: "140",
        vcodec: "none",
        acodec: "mp4a.40.2",
        tbr: 128,
      },
      {
        format_id: "399",
        height: 2160,
        vcodec: "av01",
        acodec: "none",
        has_drm: true,
      },
      {
        format_id: "bad/selector",
        height: 144,
        vcodec: "avc1",
        acodec: "none",
      },
    ],
    ...overrides,
  };
}

test("validates and canonicalizes supported platform URLs", () => {
  for (const url of [
    `https://www.youtube.com/watch?v=${VIDEO_ID}&list=playlist`,
    `https://youtu.be/${VIDEO_ID}`,
    `https://m.youtube.com/shorts/${VIDEO_ID}`,
    `https://music.youtube.com/live/${VIDEO_ID}`,
  ]) {
    assert.deepEqual(validateMediaUrl(url), {
      platform: "YouTube",
      mediaId: VIDEO_ID,
      url: `https://www.youtube.com/watch?v=${VIDEO_ID}`,
    });
  }

  assert.deepEqual(
    validateMediaUrl("https://www.tiktok.com/@sample/video/6742501081818877190"),
    {
      platform: "TikTok",
      mediaId: "6742501081818877190",
      url: "https://www.tiktok.com/@sample/video/6742501081818877190",
    }
  );
  for (const url of [
    "not a URL",
    "file:///C:/private/video.mp4",
    `https://user:pass@www.youtube.com/watch?v=${VIDEO_ID}`,
    `https://www.youtube.com.evil.test/watch?v=${VIDEO_ID}`,
    `https://www.youtube.com:8443/watch?v=${VIDEO_ID}`,
    "https://www.youtube.com/playlist?list=playlist",
    "https://youtu.be/short",
    "https://fb.watch/abc",
  ]) {
    assert.throws(() => validateMediaUrl(url), {
      code: "UNSUPPORTED_URL",
      message: "This link is not supported. Supported: YouTube, TikTok, Instagram, Facebook, X.",
    });
  }
});

test("normalizes an adapter identity, safe thumbnail, and combined-source MP3 fallback", () => {
  const info = {
    extractor_key: "TikTok",
    id: "6742501081818877190",
    title: "Public TikTok",
    thumbnail: "https://p16-sign.tiktokcdn-us.com/video.jpg",
    duration: 27,
    formats: [
      {
        format_id: "play_addr",
        height: 720,
        vcodec: "h264",
        acodec: "aac",
        tbr: 1200,
      },
    ],
  };
  const normalized = normalizeYtDlpInfo(info, info.id, "TikTok");
  assert.equal(normalized.platform, "TikTok");
  assert.equal(normalized.thumbnail, info.thumbnail);
  assert.deepEqual(normalized.audioOptions, [
    { format: "mp3", label: "MP3", sourceFormatIds: ["play_addr"] },
  ]);
  assert.equal(normalized.videoOptions[0].selector, "play_addr");

  const now = Date.now();
  const analysis = createAnalysis(
    info,
    info.id,
    "TikTok",
    `https://www.tiktok.com/@sample/video/${info.id}`,
    now
  );
  try {
    assert.equal(analysis.platform, "TikTok");
    assert.equal(
      getAnalysisMediaUrl(analysis.analysisId, now),
      `https://www.tiktok.com/@sample/video/${info.id}`
    );
    assert.deepEqual(
      resolveFormatSelection(analysis.analysisId, "audio", analysis.audioOptions[0].formatKey, now)
        .format.sourceFormatIds,
      ["play_addr"]
    );
  } finally {
    expireAnalyses(now + ANALYSIS_TTL_MS + 1);
  }
});

test("accepts X status identity mismatch and normalizes missing duration to null", () => {
  const xInfo = {
    extractor_key: "Twitter",
    id: "1577855447914409984",
    title: "Public X status",
    duration: 60,
    formats: [
      {
        format_id: "hls-720p",
        height: 720,
        vcodec: "h264",
        acodec: "aac",
      },
    ],
  };
  assert.equal(
    normalizeYtDlpInfo(xInfo, "1577855540407197696", "X").platform,
    "X"
  );
  assert.throws(
    () =>
      normalizeYtDlpInfo(
        { ...xInfo, extractor_key: "TwitterBroadcast" },
        "1577855540407197696",
        "X"
      ),
    { code: "INVALID_ANALYSIS" }
  );
  const instagramInfo = {
    ...xInfo,
    extractor_key: "Instagram",
    id: "Chunk8-jurw",
    duration: undefined,
  };
  assert.equal(
    normalizeYtDlpInfo(instagramInfo, instagramInfo.id, "Instagram").duration,
    null
  );
});

test("normalizes fixture metadata and only real, non-DRM available formats", () => {
  const normalized = normalizeYtDlpInfo(createInfo(), VIDEO_ID);

  assert.equal(normalized.title, "Example Video");
  assert.equal(normalized.thumbnail, `https://i.ytimg.com/vi/${VIDEO_ID}/hqdefault.jpg`);
  assert.equal(normalized.duration, 125);
  assert.equal(normalized.platform, "YouTube");
  assert.deepEqual(
    normalized.videoOptions.map(({ height, label, selector }) => ({ height, label, selector })),
    [
      { height: 1080, label: "1080p", selector: "137+140" },
      { height: 720, label: "720p", selector: "22" },
    ]
  );
  assert.deepEqual(
    normalized.audioOptions.map(({ format, label }) => ({ format, label })),
    [{ format: "mp3", label: "MP3" }]
  );
});

test("does not expose internal format selectors in registered analysis responses", () => {
  const now = Date.now();
  const analysis = createAnalysis(createInfo(), VIDEO_ID, now);
  try {
    assert.match(analysis.analysisId, /^[a-f0-9]{64}$/);
    assert.equal(analysis.videoOptions[0].label, "1080p");
    assert.match(analysis.videoOptions[0].formatKey, /^[a-f0-9]{32}$/);
    assert.equal(analysis.audioOptions[0].label, "MP3");
    const serialized = JSON.stringify([...analysis.videoOptions, ...analysis.audioOptions]);
    assert.equal(serialized.includes("137"), false);
    assert.equal(serialized.includes("140"), false);
    assert.equal(serialized.includes("bestaudio"), false);
    assert.equal(serialized.includes("format_id"), false);

    const selection = resolveFormatSelection(
      analysis.analysisId,
      "video",
      analysis.videoOptions[0].formatKey,
      now
    );
    assert.equal(selection.format.selector, "137+140");
    assert.equal(selection.format.mode, "video");
    const audioSelection = resolveFormatSelection(
      analysis.analysisId,
      "audio",
      analysis.audioOptions[0].formatKey,
      now
    );
    assert.equal(audioSelection.format.format, "mp3");
    assert.deepEqual(audioSelection.format.sourceFormatIds, ["140"]);
    assert.throws(
      () => resolveFormatSelection(analysis.analysisId, "audio", analysis.videoOptions[0].formatKey, now),
      { code: "INVALID_FORMAT" }
    );
    assert.throws(
      () => resolveFormatSelection(analysis.analysisId, "video", "arbitrary-selector", now),
      { code: "INVALID_FORMAT" }
    );
    assert.throws(
      () => resolveFormatSelection(analysis.analysisId, "both", analysis.videoOptions[0].formatKey, now),
      { code: "INVALID_MODE" }
    );
  } finally {
    expireAnalyses(now + ANALYSIS_TTL_MS + 1);
  }
});

test("keeps nonnumeric format IDs and selectors behind opaque format keys", () => {
  const now = Date.now();
  const analysis = createAnalysis(
    createInfo({
      formats: [
        {
          format_id: "hls-720p",
          height: 720,
          vcodec: "avc1",
          acodec: "none",
        },
        {
          format_id: "audio_128",
          vcodec: "none",
          acodec: "opus",
        },
      ],
    }),
    VIDEO_ID,
    now
  );
  try {
    const serialized = JSON.stringify(analysis);
    assert.equal(serialized.includes("hls-720p"), false);
    assert.equal(serialized.includes("audio_128"), false);
    assert.equal(serialized.includes("hls-720p+audio_128"), false);
    assert.match(analysis.videoOptions[0].formatKey, /^[a-f0-9]{32}$/);

    const selection = resolveFormatSelection(
      analysis.analysisId,
      "video",
      analysis.videoOptions[0].formatKey,
      now
    );
    assert.equal(selection.format.selector, "hls-720p+audio_128");
  } finally {
    expireAnalyses(now + ANALYSIS_TTL_MS + 1);
  }
});

test("expires analyses and rejects malformed or unsupported extractor metadata", () => {
  const now = Date.now();
  const analysis = createAnalysis(createInfo(), VIDEO_ID, now);
  assert.equal(expireAnalyses(now + ANALYSIS_TTL_MS), 1);
  assert.throws(() => getAnalysis(analysis.analysisId, now + ANALYSIS_TTL_MS), {
    code: "ANALYSIS_NOT_FOUND",
  });

  for (const info of [
    null,
    createInfo({ extractor_key: "Generic" }),
    createInfo({ id: "another-video" }),
    createInfo({ formats: [{ format_id: "id", vcodec: "none", acodec: "none" }] }),
    createInfo({ duration: 2 * 60 * 60 + 1 }),
  ]) {
    assert.throws(() => normalizeYtDlpInfo(info, VIDEO_ID));
  }
});

test("normalizes missing and invalid durations to null and enforces the two-hour limit", () => {
  const invalidDurations = [undefined, null, "125", Number.NaN, Number.POSITIVE_INFINITY, 0, -1];
  for (const duration of invalidDurations) {
    const info = createInfo();
    if (duration === undefined) {
      delete info.duration;
    } else {
      info.duration = duration;
    }
    assert.equal(normalizeYtDlpInfo(info, VIDEO_ID).duration, null);
  }

  assert.throws(
    () => normalizeYtDlpInfo(createInfo({ duration: 2 * 60 * 60 + 1 }), VIDEO_ID),
    { code: "DURATION_LIMIT" }
  );
});

test("trims codecs and ignores absent, malformed, or unsupported codec values", () => {
  const normalized = normalizeYtDlpInfo(
    createInfo({
      formats: [
        {
          format_id: "137",
          height: 360,
          vcodec: " avc1.640028 ",
          acodec: " none ",
        },
        {
          format_id: "140",
          vcodec: "   ",
          acodec: " mp4a.40.2 ",
        },
      ],
    }),
    VIDEO_ID
  );
  assert.deepEqual(normalized.videoOptions.map(({ selector }) => selector), [
    "137+140",
  ]);
  assert.deepEqual(normalized.audioOptions.map(({ format }) => format), ["mp3"]);

  for (const format of [
    { format_id: "1", height: 360, vcodec: "none ", acodec: "none" },
    { format_id: "1", height: 360, vcodec: " NONE ", acodec: "none" },
    { format_id: "1", height: 360, vcodec: "   ", acodec: "\t" },
    { format_id: "1", height: 360, vcodec: "not a codec", acodec: "unknown" },
  ]) {
    assert.throws(
      () => normalizeYtDlpInfo(createInfo({ formats: [format] }), VIDEO_ID),
      { code: "NO_SUPPORTED_FORMATS" }
    );
  }
});

test("accepts safe nonnumeric format IDs and rejects selector-shaped IDs", () => {
  for (const formatId of [
    "best",
    "bestaudio",
    "bestvideo",
    "worst",
    "all",
    "mergeall",
    "b",
    "bv",
    "ba",
    "137+bestaudio",
    "137/140",
    "137,140",
    "--format",
    "137:best",
    "id with spaces",
    "format[id]",
    "format/id",
    "format+id",
    "",
    null,
  ]) {
    assert.throws(
      () =>
        normalizeYtDlpInfo(
          createInfo({
            formats: [
              {
                format_id: formatId,
                height: 360,
                vcodec: "avc1",
                acodec: "none",
              },
            ],
          }),
          VIDEO_ID
        ),
      { code: "NO_SUPPORTED_FORMATS" },
      String(formatId)
    );
  }

  const validFormatCases = [
    {
      formatId: "137",
      format: { height: 360, vcodec: "avc1", acodec: "none" },
      extraFormats: [
        { format_id: "140", vcodec: "none", acodec: "mp4a.40.2" },
      ],
      expectedVideoSelector: "137+140",
    },
    {
      formatId: "248",
      format: { height: 360, vcodec: "avc1", acodec: "none" },
      extraFormats: [
        { format_id: "140", vcodec: "none", acodec: "mp4a.40.2" },
      ],
      expectedVideoSelector: "248+140",
    },
    {
      formatId: "22",
      format: { height: 360, vcodec: "avc1", acodec: "mp4a.40.2" },
      expectedVideoSelector: "22",
    },
    {
      formatId: "140",
      format: { vcodec: "none", acodec: "mp4a.40.2" },
      expectedAudio: true,
    },
    {
      formatId: "hls-720p",
      format: { height: 360, vcodec: "avc1", acodec: "none" },
      extraFormats: [
        { format_id: "audio_128", vcodec: "none", acodec: "opus" },
      ],
      expectedVideoSelector: "hls-720p+audio_128",
    },
    {
      formatId: "video.v2",
      format: { height: 360, vcodec: "avc1", acodec: "none" },
      extraFormats: [
        { format_id: "audio_128", vcodec: "none", acodec: "opus" },
      ],
      expectedVideoSelector: "video.v2+audio_128",
    },
    {
      formatId: "audio_128",
      format: { vcodec: "none", acodec: "opus" },
      expectedAudio: true,
    },
    {
      formatId: "0",
      format: { height: 360, vcodec: "avc1", acodec: "none" },
      extraFormats: [
        { format_id: "audio_128", vcodec: "none", acodec: "opus" },
      ],
      expectedVideoSelector: "0+audio_128",
    },
  ];
  for (const {
    formatId,
    format,
    extraFormats = [],
    expectedVideoSelector,
    expectedAudio,
  } of validFormatCases) {
    const normalized = normalizeYtDlpInfo(
      createInfo({
        formats: [{ format_id: formatId, ...format }, ...extraFormats],
      }),
      VIDEO_ID
    );
    if (expectedVideoSelector) {
      assert.equal(normalized.videoOptions[0].selector, expectedVideoSelector, formatId);
    }
    if (expectedAudio) {
      assert.deepEqual(normalized.audioOptions.map(({ format }) => format), ["mp3"]);
    }
  }
});

test("only offers video-only formats when a supported audio format can be merged", () => {
  const videoOnly = {
    format_id: "video-720p",
    height: 720,
    vcodec: "avc1",
    acodec: "none",
  };
  const audioOnly = {
    format_id: "audio_128",
    vcodec: "none",
    acodec: "opus",
  };

  const combined = normalizeYtDlpInfo(
    createInfo({ formats: [videoOnly, audioOnly] }),
    VIDEO_ID
  );
  assert.deepEqual(combined.videoOptions.map(({ selector }) => selector), [
    "video-720p+audio_128",
  ]);
  assert.deepEqual(combined.audioOptions.map(({ label }) => label), ["MP3"]);

  for (const unsupportedAudio of [
    { ...audioOnly, acodec: "unknown-codec" },
    { ...audioOnly, has_drm: true },
  ]) {
    assert.throws(
      () =>
        normalizeYtDlpInfo(
          createInfo({ formats: [videoOnly, unsupportedAudio] }),
          VIDEO_ID
        ),
      { code: "NO_SUPPORTED_FORMATS" }
    );
  }
});

test("offers MP3 only when a supported non-DRM audio-only source exists", () => {
  const normalized = normalizeYtDlpInfo(
    createInfo({
      formats: [
        {
          format_id: "audio-main",
          vcodec: "none",
          acodec: "mp4a.40.2",
        },
      ],
    }),
    VIDEO_ID
  );
  assert.deepEqual(normalized.videoOptions, []);
  assert.deepEqual(normalized.audioOptions.map(({ label }) => label), ["MP3"]);

  for (const format of [
    { format_id: "audio-main", vcodec: "none", acodec: "unrecognized" },
    { format_id: "audio-main", vcodec: "none", acodec: "opus", has_drm: true },
  ]) {
    assert.throws(
      () => normalizeYtDlpInfo(createInfo({ formats: [format] }), VIDEO_ID),
      { code: "NO_SUPPORTED_FORMATS" }
    );
  }
});

test("reports an expired analysis identifier distinctly on its first lookup", () => {
  const now = Date.now();
  const analysis = createAnalysis(createInfo(), VIDEO_ID, now);
  assert.throws(
    () => getAnalysis(analysis.analysisId, now + ANALYSIS_TTL_MS),
    { code: "ANALYSIS_EXPIRED" }
  );
});

test("rejects unsafe thumbnail URLs and does not fabricate a thumbnail", () => {
  const normalized = normalizeYtDlpInfo(
    createInfo({ thumbnail: "http://127.0.0.1/private.png" }),
    VIDEO_ID
  );
  assert.equal(normalized.thumbnail, null);
});
