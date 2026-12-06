import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { createMediaAnalysisManager } from "../src/services/mediaAnalysisManager.js";
import { createMediaJobManager } from "../src/services/mediaJobManager.js";

const ANALYSIS_A = "a".repeat(64);
const ANALYSIS_B = "b".repeat(64);
const FORMAT_A = "c".repeat(32);
const FORMAT_B = "d".repeat(32);
const JOB_A = "1".repeat(64);
const JOB_B = "2".repeat(64);
const JOB_C = "3".repeat(64);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function jobResponse(jobId, status = "queued", progress = null, overrides = {}) {
  const isReady = status === "completed";
  return {
    jobId,
    statusUrl: `/api/media/jobs/${jobId}`,
    status,
    stage: status === "queued" ? "queued" : status,
    progress,
    outputs: {
      video: isReady
        ? {
            status: "ready",
            downloadUrl: `http://127.0.0.1:5000/api/media/jobs/${jobId}/download?format=video`,
          }
        : { status: status === "failed" ? "failed" : status === "cancelled" ? "cancelled" : "pending" },
    },
    error: status === "failed" ? { code: "PROCESSING_FAILED", message: "Job failed." } : null,
    ...overrides,
  };
}

function createTimerDriver() {
  let nextId = 0;
  const timers = new Map();
  return {
    setTimeout(callback, delay) {
      const id = ++nextId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    get size() {
      return timers.size;
    },
    async runNext() {
      const entry = timers.entries().next().value;
      assert(entry, "expected a scheduled timer");
      timers.delete(entry[0]);
      entry[1].callback();
      await flushPromises();
    },
  };
}

async function flushPromises() {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

function createJobManager(api, timers = createTimerDriver()) {
  return {
    manager: createMediaJobManager(api, {
      pollIntervalMs: 1,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    }),
    timers,
  };
}

const metadataA = {
  title: "First video",
  thumbnail: "https://i.ytimg.com/vi/first/default.jpg",
  selectedFormat: "1080p",
};

test("keeps analysis requests independent and ignores stale analysis responses", async () => {
  const requests = new Map();
  const manager = createMediaAnalysisManager((url) => {
    const request = deferred();
    requests.set(url, request);
    return request.promise;
  });

  const first = manager.analyze("https://youtube.test/first");
  const duplicate = manager.analyze("https://youtube.test/first");
  await flushPromises();
  assert.equal(requests.size, 1);

  const latest = manager.analyze("https://youtube.test/second");
  await flushPromises();
  requests.get("https://youtube.test/second").resolve({ analysisId: ANALYSIS_B });
  await latest;
  requests.get("https://youtube.test/first").resolve({ analysisId: ANALYSIS_A });
  await first;
  await duplicate;

  assert.equal(manager.getSnapshot().analysis.analysisId, ANALYSIS_B);
  assert.equal(manager.getSnapshot().status, "success");
});

test("keeps each created job's selection metadata and progress independent", async () => {
  const calls = [];
  const { manager, timers } = createJobManager({
    createMediaJob: async (analysisId, mode, formatKey) => {
      calls.push({ analysisId, mode, formatKey });
      return jobResponse(analysisId === ANALYSIS_A ? JOB_A : JOB_B);
    },
    getMediaJob: async (jobId) =>
      jobResponse(jobId, "processing", jobId === JOB_A ? 24 : 67, {
        stage: "downloading",
      }),
  });

  await manager.startJob(ANALYSIS_A, "video", FORMAT_A, metadataA);
  await manager.startJob(ANALYSIS_B, "audio", FORMAT_B, {
    title: "Second audio",
    thumbnail: null,
    selectedFormat: "MP3",
  });
  assert.deepEqual(calls, [
    { analysisId: ANALYSIS_A, mode: "video", formatKey: FORMAT_A },
    { analysisId: ANALYSIS_B, mode: "audio", formatKey: FORMAT_B },
  ]);
  await timers.runNext();
  await timers.runNext();

  const jobs = manager.getSnapshot().jobsById;
  assert.equal(jobs[JOB_A].progress, 24);
  assert.equal(jobs[JOB_A].title, metadataA.title);
  assert.equal(jobs[JOB_A].thumbnail, metadataA.thumbnail);
  assert.equal(jobs[JOB_A].selectedFormat, "1080p");
  assert.equal(jobs[JOB_A].mode, "video");
  assert.equal(jobs[JOB_B].progress, 67);
  assert.equal(jobs[JOB_B].title, "Second audio");
  assert.equal(jobs[JOB_B].selectedFormat, "MP3");
  assert.equal(jobs[JOB_B].mode, "audio");
});

test("analyzing another URL leaves an existing download untouched", async () => {
  const analysisRequests = new Map();
  const analysisManager = createMediaAnalysisManager((url) => {
    const request = deferred();
    analysisRequests.set(url, request);
    return request.promise;
  });
  const { manager } = createJobManager({
    createMediaJob: async () => jobResponse(JOB_A),
  });
  await manager.startJob(ANALYSIS_A, "video", FORMAT_A, metadataA);

  const firstAnalysis = analysisManager.analyze("https://youtube.test/first");
  await flushPromises();
  analysisRequests.get("https://youtube.test/first").resolve({ analysisId: ANALYSIS_A });
  await firstAnalysis;
  const secondAnalysis = analysisManager.analyze("https://youtube.test/second");
  await flushPromises();
  analysisRequests.get("https://youtube.test/second").resolve({ analysisId: ANALYSIS_B });
  await secondAnalysis;

  assert.equal(analysisManager.getSnapshot().analysis.analysisId, ANALYSIS_B);
  assert.equal(manager.getSnapshot().jobsById[JOB_A].title, metadataA.title);
  assert.equal(manager.getSnapshot().jobsById[JOB_A].status, "queued");
});

test("completion and failure of separate jobs do not stop or overwrite each other", async () => {
  const pollCount = new Map();
  let createdCount = 0;
  const { manager, timers } = createJobManager({
    createMediaJob: async () => {
      createdCount += 1;
      return jobResponse(createdCount === 1 ? JOB_A : JOB_B);
    },
    getMediaJob: async (jobId) => {
      const attempt = (pollCount.get(jobId) || 0) + 1;
      pollCount.set(jobId, attempt);
      if (jobId === JOB_A) {
        return jobResponse(JOB_A, "completed", 100);
      }
      return jobResponse(JOB_B, "failed", null);
    },
  });
  await manager.startJob(ANALYSIS_A, "video", FORMAT_A, metadataA);
  await manager.startJob(ANALYSIS_B, "video", FORMAT_B, {
    title: "Second video",
    selectedFormat: "720p",
  });

  await timers.runNext();
  assert.equal(manager.getSnapshot().jobsById[JOB_A].status, "completed");
  assert.equal(manager.getSnapshot().jobsById[JOB_B].status, "queued");
  await timers.runNext();

  const jobs = manager.getSnapshot().jobsById;
  assert.equal(jobs[JOB_A].status, "completed");
  assert.equal(jobs[JOB_A].outputs.video.status, "ready");
  assert.equal(jobs[JOB_B].status, "failed");
  assert.equal(jobs[JOB_B].error.code, "PROCESSING_FAILED");
  assert.equal(timers.size, 0);
});

test("cancelling one job invalidates its late poll response but leaves another polling", async () => {
  const latePoll = deferred();
  const calls = [];
  const { manager, timers } = createJobManager({
    createMediaJob: async (analysisId) =>
      jobResponse(analysisId === ANALYSIS_A ? JOB_A : JOB_B),
    getMediaJob: async (jobId) => {
      calls.push(`poll:${jobId}`);
      return jobId === JOB_A
        ? latePoll.promise
        : jobResponse(JOB_B, "processing", 55, { stage: "converting" });
    },
    cancelMediaJob: async (jobId) => {
      calls.push(`cancel:${jobId}`);
      return jobResponse(jobId, "cancelled");
    },
  });
  await manager.startJob(ANALYSIS_A, "video", FORMAT_A, metadataA);
  await manager.startJob(ANALYSIS_B, "video", FORMAT_B, {
    title: "Second video",
  });

  await timers.runNext();
  const cancellation = manager.cancelJob(JOB_A);
  await cancellation;
  latePoll.resolve(jobResponse(JOB_A, "processing", 90));
  await flushPromises();
  await timers.runNext();

  const jobs = manager.getSnapshot().jobsById;
  assert.equal(jobs[JOB_A].status, "cancelled");
  assert.equal(jobs[JOB_A].progress, null);
  assert.equal(jobs[JOB_B].status, "processing");
  assert.equal(jobs[JOB_B].progress, 55);
  assert.deepEqual(calls, [`poll:${JOB_A}`, `cancel:${JOB_A}`, `poll:${JOB_B}`]);
});

test("temporary polling errors preserve job state and retry without deleting the job", async () => {
  let attempts = 0;
  const { manager, timers } = createJobManager({
    createMediaJob: async () => jobResponse(JOB_A),
    getMediaJob: async () => {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error("Temporary connection failure");
        error.code = "NETWORK_ERROR";
        throw error;
      }
      return jobResponse(JOB_A, "processing", 31, { stage: "downloading" });
    },
  });
  await manager.startJob(ANALYSIS_A, "video", FORMAT_A, metadataA);

  await timers.runNext();
  assert.equal(manager.getSnapshot().jobsById[JOB_A].status, "queued");
  assert.equal(manager.getSnapshot().jobsById[JOB_A].pollError.message, "Temporary connection failure");
  await timers.runNext();
  assert.equal(manager.getSnapshot().jobsById[JOB_A].status, "processing");
  assert.equal(manager.getSnapshot().jobsById[JOB_A].progress, 31);
  assert.equal(manager.getSnapshot().jobsById[JOB_A].pollError, null);
});

test("deduplicates rapid starts and reports backend capacity rejection without changing existing jobs", async () => {
  let createCount = 0;
  const backendError = Object.assign(new Error("Media job capacity is full. Try again later."), {
    code: "QUEUE_FULL",
    status: 503,
  });
  const { manager } = createJobManager({
    createMediaJob: async (analysisId) => {
      createCount += 1;
      if (analysisId === ANALYSIS_B) {
        throw backendError;
      }
      return jobResponse(JOB_A, "processing", 42, { stage: "downloading" });
    },
    getMediaJob: async () => jobResponse(JOB_A, "processing", 42),
  });

  const firstRequest = manager.startJob(ANALYSIS_A, "video", FORMAT_A, metadataA);
  const duplicateRequest = manager.startJob(ANALYSIS_A, "video", FORMAT_A, {
    title: "Must not replace first title",
  });
  assert.equal(firstRequest, duplicateRequest);
  await firstRequest;
  await manager.startJob(ANALYSIS_B, "video", FORMAT_B);

  const state = manager.getSnapshot();
  assert.equal(createCount, 2);
  assert.equal(state.jobsById[JOB_A].title, metadataA.title);
  assert.equal(state.jobsById[JOB_A].progress, 42);
  assert.equal(
    state.submissionsByKey[JSON.stringify([ANALYSIS_B, "video", FORMAT_B])].error.code,
    "QUEUE_FULL"
  );
  assert.deepEqual(Object.keys(state.jobsById), [JOB_A]);
});

test("pause and resume clear old timers and resume exactly one poll per active job", async () => {
  const { manager, timers } = createJobManager({
    createMediaJob: async () => jobResponse(JOB_A),
    getMediaJob: async () => jobResponse(JOB_A, "processing", 10),
  });
  await manager.startJob(ANALYSIS_A, "video", FORMAT_A, metadataA);
  assert.equal(timers.size, 1);

  manager.pause();
  assert.equal(timers.size, 0);
  manager.resume();
  assert.equal(timers.size, 1);
});

test("Hero keeps the URL editable and preserves active and completed job cards", async (t) => {
  const vite = await createServer({
    configFile: fileURLToPath(new URL("../vite.config.js", import.meta.url)),
    root: fileURLToPath(new URL("..", import.meta.url)),
    server: { middlewareMode: true },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { default: Hero } = await vite.ssrLoadModule("/src/sections/Hero.jsx");
  const translations = {
    placeholder: "Paste a link",
    heroBadge: "Downloader",
    heroTitle: "Download",
    heroTitleHighlight: "videos",
    subtitle: "Paste a URL",
    analyze: "Analyze",
    analyzing: "Analyzing",
    analysisLoading: "Loading",
    analysisFailure: "Analysis failed",
    analysisUnavailable: "Unavailable",
    modeLabel: "Output type",
    video: "Video",
    audio: "Audio",
    formatLabel: "Formats",
    noFormats: "No formats",
    duration: "Duration",
    outputLabel: "Choose output",
    downloadSelected: "Start download",
    downloading: "Starting",
    downloadResults: "Download results",
    downloadOriginal: "Original",
    downloadMp3: "MP3",
    downloadVideo: "Video",
    downloadAudio: "Audio",
    download: "Download",
    jobsTitle: "Your downloads",
    jobLabel: "Download job",
    output: "Output",
    mp4: "MP4 video",
    cancelJob: "Cancel job",
    cancelling: "Cancelling",
    pollWarning: "Status update delayed",
    processingTitle: "Processing",
    processing: "Processing",
    processingStatus: "Status",
    queued: "Queued",
    downloadingStatus: "Downloading",
    probing: "Probing",
    converting: "Converting",
    validating: "Validating",
    cancelled: "Cancelled",
    completed: "Completed",
    failed: "Failed",
    note: "Authorized videos only",
    secure: "Free",
    fast: "Fast",
    private: "Private",
  };
  const activeJob = {
    ...jobResponse(JOB_A, "processing", 20),
    title: "Still downloading",
    thumbnail: metadataA.thumbnail,
    mode: "video",
    selectedFormat: "1080p",
  };
  const completedJob = {
    ...jobResponse(JOB_B, "completed", 100, {
      outputs: {
        mp3: {
          status: "ready",
          downloadUrl: `http://127.0.0.1:5000/api/media/jobs/${JOB_B}/download?format=mp3`,
        },
      },
    }),
    title: "Finished download",
    mode: "audio",
    selectedFormat: "MP3",
  };
  const completedVideoJob = {
    ...jobResponse(JOB_C, "completed", 100),
    title: "Finished video",
    mode: "video",
    selectedFormat: "720p",
  };
  const markup = renderToStaticMarkup(
    React.createElement(Hero, {
      t: translations,
      url: "https://youtube.test/new",
      setUrl() {},
      analysis: {
        analysisId: ANALYSIS_B,
        title: "Current analysis",
        thumbnail: null,
        duration: null,
        platform: "YouTube",
        videoOptions: [{ formatKey: FORMAT_B, height: 720, label: "720p" }],
        audioOptions: [],
      },
      analysisStatus: "success",
      analysisError: null,
      analyze() {},
      resetAnalysis() {},
      mode: "video",
      setMode() {},
      selectedFormatKey: FORMAT_B,
      setSelectedFormatKey() {},
      jobs: [activeJob, completedJob, completedVideoJob],
      submissionsByKey: {},
      startJob() {},
      cancelJob() {},
    })
  );

  const urlInput = markup.match(/<input\b[^>]*aria-label="Paste a link"[^>]*>/)?.[0];
  assert(urlInput);
  assert.equal(urlInput.includes("disabled"), false);
  assert.match(markup, /Still downloading/);
  assert.match(markup, /Finished download/);
  assert.match(markup, /Finished video/);
  assert.doesNotMatch(markup, /Duration:/);
  assert.match(markup, new RegExp(`/api/media/jobs/${JOB_B}/download\\?format=mp3`));
  assert.match(markup, new RegExp(`/api/media/jobs/${JOB_C}/download\\?format=video`));
  assert.match(markup, /href="http:\/\/127\.0\.0\.1:5000\/api\/media\/jobs\//);
});
