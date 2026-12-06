const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("node:http");
const { createWorkerApp, isLoopback } = require("../src/workerServer");
const workerClient = require("../src/services/workerClient");

const TOKEN = "a".repeat(64);
const JOB_ID = "b".repeat(64);

test("API client communicates with the authenticated loopback worker", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-worker-comm-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outputPath = path.join(directory, "output.mp4");
  await fs.writeFile(outputPath, "mock-download");
  const fakeJob = {
    jobId: JOB_ID,
    statusUrl: `/api/media/jobs/${JOB_ID}`,
    status: "queued",
    stage: "queued",
    progress: null,
    outputs: { video: { status: "pending" } },
    error: null,
  };
  const analyzedUrls = [];
  const service = {
    analyze: async (url) => {
      analyzedUrls.push(url);
      return {
        analysisId: "c".repeat(64),
        title: url,
        videoOptions: [{ formatKey: "d".repeat(32) }],
      };
    },
    createJob: async () => fakeJob,
    getJob: async () => fakeJob,
    cancelJob: async () => ({ ...fakeJob, status: "cancelled" }),
    acquireOutput: async (_jobId, format) => ({
      kind: "ready",
      filePath: outputPath,
      extension: format === "mp3" ? ".mp3" : ".mp4",
      title: "عنوان الفيديو",
      release() {},
    }),
  };
  const { app } = createWorkerApp({
    config: { workerToken: TOKEN },
    service,
  });
  const server = createServer(app);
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

  const previousPort = process.env.WORKER_PORT;
  const previousToken = process.env.WORKER_AUTH_TOKEN;
  process.env.WORKER_PORT = String(server.address().port);
  process.env.WORKER_AUTH_TOKEN = TOKEN;
  t.after(() => {
    if (previousPort === undefined) {
      delete process.env.WORKER_PORT;
    } else {
      process.env.WORKER_PORT = previousPort;
    }
    if (previousToken === undefined) {
      delete process.env.WORKER_AUTH_TOKEN;
    } else {
      process.env.WORKER_AUTH_TOKEN = previousToken;
    }
  });

  const analysis = await workerClient.analyze("https://www.youtube.com/watch?v=BaW_jenozKc");
  assert.equal(analysis.analysis.title, "https://www.youtube.com/watch?v=BaW_jenozKc");
  assert.deepEqual(analyzedUrls, ["https://www.youtube.com/watch?v=BaW_jenozKc"]);

  const workerOrigin = `http://127.0.0.1:${server.address().port}`;
  const workerHeaders = {
    "content-type": "application/json",
    "x-downly-worker-token": TOKEN,
  };
  const unsupportedAnalysis = await fetch(`${workerOrigin}/internal/analyze`, {
    method: "POST",
    headers: workerHeaders,
    body: JSON.stringify({ url: "https://fb.watch/abc" }),
  });
  assert.equal(unsupportedAnalysis.status, 400);
  assert.deepEqual(await unsupportedAnalysis.json(), {
    success: false,
    error: {
      code: "UNSUPPORTED_URL",
      message: "This link is not supported. Supported: YouTube, TikTok, Instagram, Facebook, X.",
    },
  });
  assert.deepEqual(analyzedUrls, ["https://www.youtube.com/watch?v=BaW_jenozKc"]);

  const shortLinkAnalysis = await fetch(`${workerOrigin}/internal/analyze`, {
    method: "POST",
    headers: workerHeaders,
    body: JSON.stringify({ url: "https://youtu.be/BaW_jenozKc" }),
  });
  assert.equal(shortLinkAnalysis.status, 200);
  assert.deepEqual(analyzedUrls, [
    "https://www.youtube.com/watch?v=BaW_jenozKc",
    "https://www.youtube.com/watch?v=BaW_jenozKc",
  ]);

  const tiktokAnalysis = await fetch(`${workerOrigin}/internal/analyze`, {
    method: "POST",
    headers: workerHeaders,
    body: JSON.stringify({
      url: "https://m.tiktok.com/@sample/video/6742501081818877190?lang=en",
    }),
  });
  assert.equal(tiktokAnalysis.status, 200);
  assert.deepEqual(analyzedUrls, [
    "https://www.youtube.com/watch?v=BaW_jenozKc",
    "https://www.youtube.com/watch?v=BaW_jenozKc",
    "https://www.tiktok.com/@sample/video/6742501081818877190",
  ]);

  const created = await workerClient.createJob("c".repeat(64), "video", "d".repeat(32));
  assert.equal(created.job.jobId, JOB_ID);
  assert.equal((await workerClient.getJob(JOB_ID)).job.status, "queued");
  assert.equal((await workerClient.cancelJob(JOB_ID)).job.status, "cancelled");
  const output = await workerClient.getDownloadResponse(JOB_ID, "video");
  assert.equal(output.headers.get("content-type"), "video/mp4");
  assert.equal(
    output.headers.get("content-disposition"),
    'attachment; filename="_____ _______.mp4"; filename*=UTF-8\'\'%D8%B9%D9%86%D9%88%D8%A7%D9%86%20%D8%A7%D9%84%D9%81%D9%8A%D8%AF%D9%8A%D9%88.mp4'
  );
  assert.equal(await output.text(), "mock-download");

  const audioOutput = await workerClient.getDownloadResponse(JOB_ID, "mp3");
  assert.equal(audioOutput.headers.get("content-type"), "audio/mpeg");
  assert.equal(
    audioOutput.headers.get("content-disposition"),
    'attachment; filename="_____ _______.mp3"; filename*=UTF-8\'\'%D8%B9%D9%86%D9%88%D8%A7%D9%86%20%D8%A7%D9%84%D9%81%D9%8A%D8%AF%D9%8A%D9%88.mp3'
  );
  assert.equal(await audioOutput.text(), "mock-download");

  const unauthenticated = await fetch(`http://127.0.0.1:${server.address().port}/internal/jobs/${JOB_ID}`);
  assert.equal(unauthenticated.status, 403);
  assert.equal(JSON.stringify(analysis).includes(TOKEN), false);
  assert.equal(isLoopback("127.0.0.1"), true);
  assert.equal(isLoopback("::ffff:127.0.0.1"), true);
  assert.equal(isLoopback("192.168.1.10"), false);
});
