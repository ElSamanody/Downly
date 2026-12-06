import assert from "node:assert/strict";
import test from "node:test";
import {
  MediaApiError,
  resolveDownloadUrl,
  validateAnalysisResponse,
  validateJobResponse,
} from "../src/services/mediaApi.js";

function createAnalysis() {
  return {
    analysisId: "a".repeat(64),
    title: "Fixture video",
    thumbnail: "https://i.ytimg.com/vi/example/thumbnail.jpg",
    duration: 120,
    platform: "YouTube",
    videoOptions: [
      { formatKey: "b".repeat(32), height: 1080, label: "1080p" },
    ],
    audioOptions: [{ formatKey: "c".repeat(32), label: "MP3" }],
    expiresAt: Date.now() + 60_000,
  };
}

test("accepts the normalized public analysis response shape", () => {
  const payload = createAnalysis();
  assert.equal(validateAnalysisResponse(payload), payload);
});

test("accepts a null duration when yt-dlp does not provide one", () => {
  const payload = { ...createAnalysis(), duration: null };
  assert.equal(validateAnalysisResponse(payload), payload);
});

test("accepts supported platforms with only their adapter-approved thumbnail hosts", () => {
  const thumbnails = {
    YouTube: "https://i.ytimg.com/video.jpg",
    TikTok: "https://p16-sign.tiktokcdn-us.com/video.jpg",
    Instagram: "https://scontent.cdninstagram.com/video.jpg",
    Facebook: "https://scontent.fbcdn.net/video.jpg",
    X: "https://pbs.twimg.com/video.jpg",
  };
  for (const [platform, thumbnail] of Object.entries(thumbnails)) {
    const payload = { ...createAnalysis(), platform, thumbnail };
    assert.equal(validateAnalysisResponse(payload), payload, platform);
  }
  for (const [platform, thumbnail] of [
    ["TikTok", "https://ytimg.com/video.jpg"],
    ["Instagram", "https://twimg.com/video.jpg"],
    ["Facebook", "https://lookaside.fbsbx.com/video.jpg"],
    ["X", "https://fbcdn.net/video.jpg"],
  ]) {
    assert.throws(
      () => validateAnalysisResponse({ ...createAnalysis(), platform, thumbnail }),
      { code: "INVALID_RESPONSE" },
      `${platform} must reject ${thumbnail}`
    );
  }
  assert.throws(
    () => validateAnalysisResponse({ ...createAnalysis(), platform: "__proto__" }),
    { code: "INVALID_RESPONSE" }
  );
});

test("rejects analysis responses with missing required fields", () => {
  for (const field of [
    "analysisId",
    "title",
    "thumbnail",
    "duration",
    "platform",
    "videoOptions",
    "audioOptions",
    "expiresAt",
  ]) {
    const payload = createAnalysis();
    delete payload[field];
    assert.throws(() => validateAnalysisResponse(payload), {
      code: "INVALID_RESPONSE",
    });
  }
});

test("rejects malformed option data and raw selector fields", () => {
  const malformedResponses = [
    { ...createAnalysis(), analysisId: "not-an-analysis-id" },
    { ...createAnalysis(), duration: "120" },
    { ...createAnalysis(), duration: 2 * 60 * 60 + 1 },
    {
      ...createAnalysis(),
      videoOptions: [{ formatKey: "bad", height: 1080, label: "1080p" }],
    },
    {
      ...createAnalysis(),
      videoOptions: [
        {
          formatKey: "b".repeat(32),
          height: 1080,
          label: "1080p",
          selector: "137+bestaudio",
        },
      ],
    },
    { ...createAnalysis(), thumbnail: "http://127.0.0.1/image.jpg" },
    {
      ...createAnalysis(),
      audioOptions: [{ formatKey: "c".repeat(32), label: "M4A" }],
    },
    { ...createAnalysis(), audioOptions: [] , videoOptions: [] },
  ];

  for (const payload of malformedResponses) {
    assert.throws(() => validateAnalysisResponse(payload), MediaApiError);
  }
});

test("validates job status and resolves only same-origin download links", () => {
  const jobId = "d".repeat(64);
  const payload = {
    jobId,
    statusUrl: `/api/media/jobs/${jobId}`,
    status: "completed",
    stage: "completed",
    progress: 100,
    outputs: {
      video: {
        status: "ready",
        downloadUrl: `/api/media/jobs/${jobId}/download?format=video`,
      },
    },
    error: null,
  };
  const validated = validateJobResponse(payload);
  assert.equal(
    validated.outputs.video.downloadUrl,
    `http://127.0.0.1:5000/api/media/jobs/${jobId}/download?format=video`
  );
  assert.throws(() => resolveDownloadUrl("//example.test/file"), MediaApiError);
  assert.throws(
    () => resolveDownloadUrl(`/api/media/jobs/${jobId}/download?format=m4a`),
    MediaApiError
  );
  assert.throws(
    () =>
      validateJobResponse({
        ...payload,
        outputs: {
          video: {
            status: "ready",
            downloadUrl: "https://example.test/other-file",
          },
        },
      }),
    { code: "INVALID_RESPONSE" }
  );
  assert.throws(
    () =>
      validateJobResponse({
        ...payload,
        outputs: { m4a: { status: "pending" } },
      }),
    MediaApiError
  );
});
