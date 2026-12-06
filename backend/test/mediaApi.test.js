const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
process.env.FRONTEND_ORIGIN = "http://client.example.test";
const app = require("../src/server");
const workerClient = require("../src/services/workerClient");
const { MediaError } = require("../src/utils/mediaErrors");

function analysisFixture() {
  return {
    analysisId: "a".repeat(64),
    title: "Fixture video",
    thumbnail: null,
    duration: 120,
    platform: "YouTube",
    videoOptions: [{ formatKey: "b".repeat(32), height: 1080, label: "1080p" }],
    audioOptions: [{ formatKey: "c".repeat(32), label: "MP3" }],
    expiresAt: Date.now() + 60_000,
  };
}

function jobFixture(overrides = {}) {
  const jobId = "d".repeat(64);
  return {
    jobId,
    statusUrl: `/api/media/jobs/${jobId}`,
    status: "queued",
    stage: "queued",
    progress: null,
    outputs: { video: { status: "pending" } },
    error: null,
    ...overrides,
  };
}

async function postJson(baseUrl, route, body) {
  return fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://client.example.test",
    },
    body: JSON.stringify(body),
  });
}

async function startServer(t) {
  const server = http.createServer(app);
  server.listen(0, "127.0.0.1");
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      })
  );
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("proxies validated analysis, opaque job selections, cancellation, and file delivery", async (t) => {
  const analysis = analysisFixture();
  const job = jobFixture();
  const completedJob = jobFixture({
    status: "completed",
    stage: "completed",
    progress: 100,
    outputs: {
      video: {
        status: "ready",
        downloadUrl: `/api/media/jobs/${"d".repeat(64)}/download?format=video`,
      },
    },
  });
  const downloadDisposition =
    'attachment; filename="_____ _______.mp4"; filename*=UTF-8\'\'%D8%B9%D9%86%D9%88%D8%A7%D9%86%20%D8%A7%D9%84%D9%81%D9%8A%D8%AF%D9%8A%D9%88.mp4';
  let analyzedUrl;
  let analyzeCalls = 0;
  let selected;
  let cancelledJobId;
  t.mock.method(workerClient, "analyze", async (url) => {
    analyzeCalls += 1;
    analyzedUrl = url;
    return { success: true, analysis };
  });
  t.mock.method(workerClient, "createJob", async (...args) => {
    selected = args.slice(0, 3);
    return { success: true, job };
  });
  t.mock.method(workerClient, "getJob", async (jobId) => {
    assert.equal(jobId, job.jobId);
    return { success: true, job: completedJob };
  });
  t.mock.method(workerClient, "cancelJob", async (jobId) => {
    cancelledJobId = jobId;
    return { success: true, job: jobFixture({ status: "cancelled", stage: "cancelled" }) };
  });
  t.mock.method(workerClient, "getDownloadResponse", async () =>
    new Response(Buffer.from("mock output"), {
      status: 200,
      headers: {
        "content-type": "video/mp4",
        "content-disposition": downloadDisposition,
        "x-content-type-options": "nosniff",
      },
    })
  );
  const baseUrl = await startServer(t);

  const analyzeResponse = await postJson(baseUrl, "/api/analyze", {
    url: "https://youtu.be/BaW_jenozKc",
  });
  assert.equal(analyzeResponse.status, 200);
  assert.equal(analyzedUrl, "https://www.youtube.com/watch?v=BaW_jenozKc");
  assert.deepEqual(await analyzeResponse.json(), analysis);

  for (const url of [
    "https://example.com/watch?v=BaW_jenozKc",
    "https://facebook.com/watch/123",
    "https://www.youtube.com.evil.test/watch?v=BaW_jenozKc",
    "https://www.youtube.com/playlist?list=PL123",
  ]) {
    const rejectedUrl = await postJson(baseUrl, "/api/analyze", { url });
    assert.equal(rejectedUrl.status, 400, url);
  }
  assert.equal(analyzeCalls, 1);

  const invalidSelection = await postJson(baseUrl, "/api/media/jobs", {
    analysisId: analysis.analysisId,
    mode: "video",
    formatKey: "bestvideo",
  });
  assert.equal(invalidSelection.status, 400);

  const createResponse = await postJson(baseUrl, "/api/media/jobs", {
    analysisId: analysis.analysisId,
    mode: "video",
    formatKey: analysis.videoOptions[0].formatKey,
  });
  assert.equal(createResponse.status, 202);
  assert.deepEqual(selected, [analysis.analysisId, "video", analysis.videoOptions[0].formatKey]);
  assert.deepEqual(await createResponse.json(), job);

  const statusResponse = await fetch(`${baseUrl}/api/media/jobs/${job.jobId}`);
  assert.equal(statusResponse.status, 200);
  assert.deepEqual(await statusResponse.json(), completedJob);

  const cancelResponse = await fetch(`${baseUrl}/api/media/jobs/${job.jobId}`, {
    method: "DELETE",
  });
  assert.equal(cancelResponse.status, 200);
  assert.equal(cancelledJobId, job.jobId);
  assert.equal((await cancelResponse.json()).status, "cancelled");

  const fileResponse = await fetch(
    `${baseUrl}/api/media/jobs/${job.jobId}/download?format=video`
  );
  assert.equal(fileResponse.status, 200);
  assert.equal(fileResponse.headers.get("content-type"), "video/mp4");
  assert.equal(fileResponse.headers.get("content-disposition"), downloadDisposition);
  assert.equal(fileResponse.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await fileResponse.text(), "mock output");
});

test("preserves worker error codes and messages in public API errors", async (t) => {
  t.mock.method(workerClient, "analyze", async () => {
    throw new MediaError("ANALYSIS_TIMEOUT", "YouTube analysis exceeded its time limit.");
  });
  const baseUrl = await startServer(t);
  const response = await postJson(baseUrl, "/api/analyze", {
    url: "https://www.youtube.com/watch?v=BaW_jenozKc",
  });
  assert.equal(response.status, 504);
  assert.deepEqual(await response.json(), {
    success: false,
    error: {
      code: "ANALYSIS_TIMEOUT",
      message: "YouTube analysis exceeded its time limit.",
    },
  });
});

test("validates and canonicalizes supported platform URLs before calling the worker", async (t) => {
  let analyzedUrl;
  const analysis = { ...analysisFixture(), platform: "TikTok", thumbnail: null };
  t.mock.method(workerClient, "analyze", async (url) => {
    analyzedUrl = url;
    return { success: true, analysis };
  });

  const baseUrl = await startServer(t);

  const accepted = await postJson(baseUrl, "/api/analyze", {
    url: "https://m.tiktok.com/@sample/video/6742501081818877190?lang=en",
  });
  assert.equal(accepted.status, 200);
  assert.equal(analyzedUrl, "https://www.tiktok.com/@sample/video/6742501081818877190");
  assert.equal((await accepted.json()).platform, "TikTok");

  const rejected = await postJson(baseUrl, "/api/analyze", {
    url: "https://fb.watch/abc",
  });
  assert.equal(rejected.status, 400);
  assert.deepEqual(await rejected.json(), {
    success: false,
    error: {
      code: "UNSUPPORTED_URL",
      message: "This link is not supported. Supported: YouTube, TikTok, Instagram, Facebook, X.",
    },
  });
});

test("returns a clear client error when a supported platform omits duration", async (t) => {
  t.mock.method(workerClient, "analyze", async () => {
    throw new MediaError(
      "DURATION_UNAVAILABLE",
      "The media platform did not provide a usable duration."
    );
  });
  const baseUrl = await startServer(t);
  const response = await postJson(baseUrl, "/api/analyze", {
    url: "https://www.instagram.com/reel/Chunk8-jurw/",
  });
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), {
    success: false,
    error: {
      code: "DURATION_UNAVAILABLE",
      message: "The media platform did not provide a usable duration.",
    },
  });
});
