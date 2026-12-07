const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fsSync = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  ANALYSIS_TTL_MS,
  expireAnalyses,
} = require("../src/services/youtubeAnalysisService");
const { createMediaJobService } = require("../src/services/youtubeJobService");
const { MediaError } = require("../src/utils/mediaErrors");

const VIDEO_ID = "BaW_jenozKc";

function config(overrides = {}) {
  return {
    ytDlpPath: "mock-yt-dlp.exe",
    ffmpegPath: "mock-ffmpeg.exe",
    ffprobePath: "mock-ffprobe.exe",
    maxOutputBytes: 1024,
    maxDownloadBytes: 1024,
    maxWorkspaceBytes: 4096,
    maxAggregateWorkspaceBytes: 16384,
    maxRetainedJobs: 4,
    maxConcurrentJobs: 2,
    jobTimeoutMs: 2000,
    processTimeoutMs: 1000,
    analysisTimeoutMs: 1000,
    ...overrides,
  };
}

function info() {
  return {
    extractor_key: "youtube",
    id: VIDEO_ID,
    title: "Worker fixture",
    thumbnail: `https://i.ytimg.com/vi/${VIDEO_ID}/default.jpg`,
    duration: 60,
    formats: [
      { format_id: "137", ext: "mp4", height: 1080, vcodec: "avc1", acodec: "none" },
      { format_id: "140", ext: "m4a", vcodec: "none", acodec: "mp4a.40.2" },
    ],
  };
}

function tiktokInfo() {
  return {
    extractor_key: "TikTok",
    id: "6742501081818877190",
    title: "Worker TikTok fixture",
    thumbnail: "https://p16-sign.tiktokcdn-us.com/video.jpg",
    duration: 27,
    formats: [
      {
        format_id: "play_addr",
        ext: "mp4",
        height: 720,
        vcodec: "h264",
        acodec: "aac",
        tbr: 1200,
      },
    ],
  };
}

function createService(options = {}) {
  const tempRoot =
    options.tempRoot || fsSync.mkdtempSync(path.join(os.tmpdir(), "downly-yt-test-root-"));
  const service = createMediaJobService({
    config: config(options.config),
    tempRoot,
    extractInfo: options.extractInfo || (async () => info()),
    downloadFormat: options.downloadFormat,
    probeMedia: options.probeMedia,
    convertToMp3: options.convertToMp3,
    convertToMp4: options.convertToMp4,
    createWorkspace: options.createWorkspace,
    getWorkspaceSize: options.getWorkspaceSize,
    getOrphanedWorkspaceSize: options.getOrphanedWorkspaceSize,
    cleanupExpiredWorkspaces: options.cleanupExpiredWorkspaces,
  });
  service.tempRoot = tempRoot;
  const originalShutdown = service.shutdown.bind(service);
  service.shutdown = async () => {
    try {
      await originalShutdown();
    } finally {
      if (!options.tempRoot) {
        await fs.rm(tempRoot, { recursive: true, force: true });
      }
    }
  };
  return service;
}

async function waitForJob(service, jobId, expected) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const job = await service.getJob(jobId);
    if (expected.includes(job.status)) {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Job did not reach expected status: ${expected.join(", ")}`);
}

async function clearAnalysisState() {
  expireAnalyses(Date.now() + ANALYSIS_TTL_MS + 1);
}

async function runVideoJob(t, options) {
  const service = createService(options);
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });
  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const queued = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  return waitForJob(service, queued.jobId, ["completed", "failed"]);
}

function captureOutputDiscovery(t) {
  const calls = [];
  t.mock.method(console, "info", (...args) => {
    calls.push(args);
  });
  return calls;
}

function assertOutputDiscovery(calls, expected, privateValues = []) {
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "YouTube media output discovery:");
  assert.deepEqual(calls[0][1], expected);
  const serialized = JSON.stringify(calls);
  for (const value of privateValues) {
    assert.equal(serialized.includes(value), false);
  }
}

test("registers opaque selections and completes MP4 video and MP3 audio jobs with mocked tools", async (t) => {
  const converted = [];
  const service = createService({
    downloadFormat: async (_url, selector, workspace, options) => {
      options.onProgress(35);
      const filename = selector.includes("+")
        ? "download-137+140.mkv"
        : "download-140.m4a";
      const filePath = path.join(workspace.directory, filename);
      await fs.writeFile(filePath, "mock-media");
      return { printedPath: filePath };
    },
    probeMedia: async (filePath) => {
      if (filePath.endsWith(".mp4")) {
        return {
          duration: 60,
          container: "mov,mp4,m4a,3gp,3g2,mj2",
          filenameMetadata: { majorBrand: "isom" },
          video: { codec: "h264", height: 1080 },
          audio: { codec: "aac" },
        };
      }
      if (filePath.endsWith(".mp3")) {
        return { duration: 60, container: "mp3", video: null, audio: { codec: "mp3" } };
      }
      return {
        duration: 60,
        container: filePath.endsWith(".mkv") ? "matroska,webm" : "mov,mp4,m4a,3gp,3g2,mj2",
        video: filePath.endsWith(".mkv") ? { codec: "h264", height: 1080 } : null,
        audio: { codec: "aac" },
      };
    },
    convertToMp4: async (_input, output) => {
      await fs.writeFile(output, "mock-mp4");
    },
    convertToMp3: async (_input, output, _duration, onProgress) => {
      converted.push("mp3");
      onProgress(72);
      await fs.writeFile(output, "mock-mp3");
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://youtu.be/${VIDEO_ID}`);
  assert.equal(analysis.platform, "YouTube");
  assert.equal(JSON.stringify(analysis).includes('"137"'), false);
  assert.equal(JSON.stringify(analysis).includes("bestaudio"), false);
  const videoJob = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const completeVideo = await waitForJob(service, videoJob.jobId, ["completed", "failed"]);
  assert.equal(completeVideo.status, "completed");
  assert.equal(completeVideo.outputs.video.status, "ready");
  assert.equal(completeVideo.title, undefined);
  assert.equal(JSON.stringify(completeVideo).includes("download-"), false);
  assert.equal(JSON.stringify(completeVideo).includes('"137"'), false);
  const videoOutput = await service.acquireOutput(videoJob.jobId, "video");
  assert.equal(videoOutput.title, "Worker fixture");
  assert.equal(videoOutput.extension, ".mp4");
  videoOutput.release();

  const audioJob = await service.createJob(
    analysis.analysisId,
    "audio",
    analysis.audioOptions[0].formatKey
  );
  const completed = await waitForJob(service, audioJob.jobId, ["completed", "failed"]);
  assert.equal(completed.status, "completed");
  assert.equal(completed.outputs.mp3.status, "ready");
  const audioOutput = await service.acquireOutput(audioJob.jobId, "mp3");
  assert.equal(audioOutput.kind, "ready");
  assert.equal(audioOutput.extension, ".mp3");
  assert((await fs.stat(audioOutput.filePath)).size > 0);
  audioOutput.release();
  assert.deepEqual(converted, ["mp3"]);
});

test("revalidates supported platform URLs before extraction", async (t) => {
  const extractedUrls = [];
  const service = createService({
    extractInfo: async (url) => {
      extractedUrls.push(url);
      return url.includes("tiktok.com") ? tiktokInfo() : info();
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  await assert.rejects(
    service.analyze("https://fb.watch/abc"),
    { code: "UNSUPPORTED_URL" }
  );
  assert.deepEqual(extractedUrls, []);

  const analysis = await service.analyze(`https://youtu.be/${VIDEO_ID}`);
  assert.equal(analysis.platform, "YouTube");
  assert.deepEqual(extractedUrls, [
    `https://www.youtube.com/watch?v=${VIDEO_ID}`,
  ]);

  const tiktokAnalysis = await service.analyze(
    "https://m.tiktok.com/@sample/video/6742501081818877190?lang=en"
  );
  assert.equal(tiktokAnalysis.platform, "TikTok");
  assert.deepEqual(extractedUrls, [
    `https://www.youtube.com/watch?v=${VIDEO_ID}`,
    "https://www.tiktok.com/@sample/video/6742501081818877190",
  ]);
});

test("uses the platform URL and combined audio source in a generic media job", async (t) => {
  const calls = [];
  t.mock.method(console, "error", (...args) => calls.push(args));
  let downloadedUrl;
  let selector;
  const service = createService({
    extractInfo: async () => tiktokInfo(),
    downloadFormat: async (url, formatSelector) => {
      downloadedUrl = url;
      selector = formatSelector;
      throw new MediaError("YOUTUBE_DOWNLOAD_FAILED", "mock download failure");
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });
  const analysis = await service.analyze(
    "https://www.tiktok.com/@sample/video/6742501081818877190"
  );
  const job = await service.createJob(
    analysis.analysisId,
    "audio",
    analysis.audioOptions[0].formatKey
  );
  const failed = await waitForJob(service, job.jobId, ["failed"]);
  assert.equal(failed.status, "failed");
  assert.equal(
    downloadedUrl,
    "https://www.tiktok.com/@sample/video/6742501081818877190"
  );
  assert.equal(selector, "play_addr");
  assert(calls.some(([message]) => message === "TikTok media job processing failed:"));
});

test("downloads and converts media with a null analysis duration using the probed duration", async (t) => {
  let conversionDuration;
  const service = createService({
    extractInfo: async () => ({ ...tiktokInfo(), duration: undefined }),
    downloadFormat: async (_url, _selector, workspace) => {
      const filePath = path.join(workspace.directory, "download-play_addr.mp4");
      await fs.writeFile(filePath, "mock-source");
      return { printedPath: filePath };
    },
    probeMedia: async (filePath) => {
      if (filePath.endsWith(".mp3")) {
        return { duration: 27, container: "mp3", video: null, audio: { codec: "mp3" } };
      }
      return {
        duration: 27,
        container: "mov,mp4,m4a,3gp,3g2,mj2",
        filenameMetadata: { majorBrand: "isom" },
        video: { codec: "h264", height: 720 },
        audio: { codec: "aac" },
      };
    },
    convertToMp3: async (_input, output, duration) => {
      conversionDuration = duration;
      await fs.writeFile(output, "mock-mp3");
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(
    "https://www.tiktok.com/@sample/video/6742501081818877190"
  );
  assert.equal(analysis.duration, null);
  const queued = await service.createJob(
    analysis.analysisId,
    "audio",
    analysis.audioOptions[0].formatKey
  );
  const completed = await waitForJob(service, queued.jobId, ["completed", "failed"]);
  assert.equal(completed.status, "completed");
  assert.equal(completed.outputs.mp3.status, "ready");
  assert.equal(conversionDuration, 27);
});

test("accepts TikTok final height matching the probed source when yt-dlp height differs", async (t) => {
  let probeCount = 0;
  let conversionCount = 0;
  const service = createService({
    extractInfo: async () => tiktokInfo(),
    downloadFormat: async (_url, _selector, workspace) => {
      const filePath = path.join(workspace.directory, "download-play_addr.mp4");
      await fs.writeFile(filePath, "mock-source");
      return { printedPath: filePath };
    },
    probeMedia: async () => {
      probeCount += 1;
      if (probeCount === 1) {
        return {
          duration: 27,
          container: "matroska,webm",
          filenameMetadata: { majorBrand: null },
          video: { codec: "h264", height: 1080 },
          audio: { codec: "aac" },
        };
      }
      return {
        duration: 27,
        container: "mov,mp4,m4a,3gp,3g2,mj2",
        filenameMetadata: { majorBrand: "isom" },
        video: { codec: "h264", height: 1080 },
        audio: { codec: "aac" },
      };
    },
    convertToMp4: async (_input, output) => {
      conversionCount += 1;
      await fs.writeFile(output, "mock-mp4");
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(
    "https://www.tiktok.com/@sample/video/6742501081818877190"
  );
  assert.equal(analysis.videoOptions[0].height, 720);
  const queued = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const completed = await waitForJob(service, queued.jobId, ["completed", "failed"]);

  assert.equal(completed.status, "completed");
  assert.equal(completed.outputs.video.status, "ready");
  assert.equal(probeCount, 2);
  assert.equal(conversionCount, 1);
});

test("keeps YouTube height validation strict and logs only safe output properties", async (t) => {
  const diagnosticCalls = [];
  t.mock.method(console, "error", (...args) => diagnosticCalls.push(args));
  let probeCount = 0;
  const service = createService({
    extractInfo: async () => info(),
    downloadFormat: async (_url, _selector, workspace) => {
      const filePath = path.join(workspace.directory, "download-video.mkv");
      await fs.writeFile(filePath, "mock-source");
      return { printedPath: filePath };
    },
    probeMedia: async () => {
      probeCount += 1;
      if (probeCount === 1) {
        return {
          duration: 60,
          container: "matroska,webm",
          video: { codec: "h264", height: 720 },
          audio: { codec: "aac" },
        };
      }
      return {
        duration: 60,
        container: "mov,mp4,m4a,3gp,3g2,mj2",
        filenameMetadata: { majorBrand: "isom" },
        video: { codec: "h264", height: 720 },
        audio: { codec: "aac" },
      };
    },
    convertToMp4: async (_input, output) => {
      await fs.writeFile(output, "mock-mp4");
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const queued = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const failed = await waitForJob(service, queued.jobId, ["completed", "failed"]);

  assert.equal(failed.status, "failed");
  assert.equal(failed.error.code, "INVALID_MEDIA");
  const diagnostic = diagnosticCalls.find(
    ([message]) => message === "Media video output validation failed:"
  );
  assert.ok(diagnostic);
  assert.deepEqual(diagnostic[1], {
    sourceContainerNames: ["matroska", "webm"],
    outputContainerNames: ["mov", "mp4", "m4a", "3gp", "3g2", "mj2"],
    videoCodec: "h264",
    audioCodec: "aac",
    probedHeight: 720,
    expectedHeight: 1080,
  });
  assert.equal(JSON.stringify(diagnostic).includes(service.tempRoot), false);
  assert.equal(JSON.stringify(diagnostic).includes("youtube.com"), false);
});

test("resolves opaque selections to safe nonnumeric yt-dlp format IDs", async (t) => {
  let downloadedSelector;
  const service = createService({
    extractInfo: async () => ({
      ...info(),
      formats: [
        {
          format_id: "hls-video.720",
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
    downloadFormat: async (_url, selector) => {
      downloadedSelector = selector;
      throw new MediaError("YOUTUBE_DOWNLOAD_FAILED", "mock download failure");
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://youtu.be/${VIDEO_ID}`);
  const created = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const completed = await waitForJob(service, created.jobId, ["failed"]);

  assert.equal(downloadedSelector, "hls-video.720+audio_128");
  assert.equal(completed.status, "failed");
});

test("keeps compatible MP4 video and genuine MP3 audio without conversion", async (t) => {
  let videoConversions = 0;
  let audioConversions = 0;
  const service = createService({
    extractInfo: async () => ({
      ...info(),
      formats: [
        { format_id: "22", ext: "mp4", height: 1080, vcodec: "avc1", acodec: "mp4a.40.2" },
        { format_id: "8", ext: "mp3", vcodec: "none", acodec: "mp3", tbr: 192 },
      ],
    }),
    downloadFormat: async (_url, selector, workspace) => {
      const extension = selector === "22" ? ".mp4" : ".mp3";
      const filePath = path.join(workspace.directory, `download-source${extension}`);
      await fs.writeFile(filePath, "mock source");
      return { printedPath: filePath };
    },
    probeMedia: async (filePath) =>
      filePath.endsWith(".mp4")
        ? {
            duration: 60,
            container: "mov,mp4,m4a,3gp,3g2,mj2",
            filenameMetadata: { majorBrand: "isom" },
            video: { codec: "h264", height: 1080 },
            audio: { codec: "aac" },
          }
        : { duration: 60, container: "mp3", video: null, audio: { codec: "mp3" } },
    convertToMp4: async () => {
      videoConversions += 1;
    },
    convertToMp3: async () => {
      audioConversions += 1;
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://youtu.be/${VIDEO_ID}`);
  const videoJob = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  assert.equal((await waitForJob(service, videoJob.jobId, ["completed", "failed"])).status, "completed");
  const audioJob = await service.createJob(
    analysis.analysisId,
    "audio",
    analysis.audioOptions[0].formatKey
  );
  assert.equal((await waitForJob(service, audioJob.jobId, ["completed", "failed"])).status, "completed");
  assert.equal(videoConversions, 0);
  assert.equal(audioConversions, 0);
});

test("converts incompatible video codecs and rejects a QuickTime-branded result", async (t) => {
  let conversionCount = 0;
  const failed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      const filePath = path.join(workspace.directory, "download-source.webm");
      await fs.writeFile(filePath, "mock webm");
      return { printedPath: filePath };
    },
    probeMedia: async (filePath) =>
      filePath.endsWith(".mp4")
        ? {
            duration: 60,
            container: "mov,mp4,m4a,3gp,3g2,mj2",
            filenameMetadata: { majorBrand: "qt  " },
            video: { codec: "h264", height: 1080 },
            audio: { codec: "aac" },
          }
        : {
            duration: 60,
            container: "matroska,webm",
            video: { codec: "vp9", height: 1080 },
            audio: { codec: "opus" },
          },
    convertToMp4: async (_input, output) => {
      conversionCount += 1;
      await fs.writeFile(output, "mock incompatible output");
    },
  });

  assert.equal(conversionCount, 1);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error.code, "INVALID_MEDIA");
});

test("rejects video conversion that changes the selected resolution", async (t) => {
  const failed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      const filePath = path.join(workspace.directory, "download-source.webm");
      await fs.writeFile(filePath, "mock webm");
      return { printedPath: filePath };
    },
    probeMedia: async (filePath) =>
      filePath.endsWith(".mp4")
        ? {
            duration: 60,
            container: "mov,mp4,m4a,3gp,3g2,mj2",
            filenameMetadata: { majorBrand: "isom" },
            video: { codec: "h264", height: 720 },
            audio: { codec: "aac" },
          }
        : {
            duration: 60,
            container: "matroska,webm",
            video: { codec: "vp9", height: 1080 },
            audio: { codec: "opus" },
          },
    convertToMp4: async (_input, output) => {
      await fs.writeFile(output, "mock scaled output");
    },
  });

  assert.equal(failed.status, "failed");
  assert.equal(failed.error.code, "INVALID_MEDIA");
});

test("converts AAC and Opus audio to MP3 and rejects an invalid MP3 result", async (t) => {
  let downloadIndex = 0;
  let invalidOutput = false;
  const convertedSources = [];
  const probePhases = [];
  const service = createService({
    extractInfo: async () => ({
      ...info(),
      formats: [
        { format_id: "140", ext: "m4a", vcodec: "none", acodec: "mp4a.40.2" },
        { format_id: "251", ext: "webm", vcodec: "none", acodec: "opus" },
      ],
    }),
    downloadFormat: async (_url, _selector, workspace) => {
      const extension = downloadIndex++ === 0 ? ".m4a" : ".webm";
      const filePath = path.join(workspace.directory, `download-source${extension}`);
      await fs.writeFile(filePath, "mock audio");
      return { printedPath: filePath };
    },
    probeMedia: async (filePath, options) => {
      probePhases.push(options.probePhase);
      if (filePath.endsWith(".m4a")) {
        return {
          duration: 60,
          container: "mov,mp4,m4a,3gp,3g2,mj2",
          filenameMetadata: { majorBrand: "isom" },
          audio: { codec: "aac" },
        };
      }
      if (filePath.endsWith(".webm")) {
        return { duration: 60, container: "matroska,webm", audio: { codec: "opus" } };
      }
      return {
        duration: 60,
        container: "mp3",
        audio: { codec: invalidOutput ? "aac" : "mp3" },
      };
    },
    convertToMp3: async (input, output) => {
      convertedSources.push(path.extname(input));
      await fs.writeFile(output, "mock invalid mp3");
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://youtu.be/${VIDEO_ID}`);
  const outcomes = [];
  for (let index = 0; index < 2; index += 1) {
    const queued = await service.createJob(
      analysis.analysisId,
      "audio",
      analysis.audioOptions[0].formatKey
    );
    outcomes.push(await waitForJob(service, queued.jobId, ["completed", "failed"]));
  }
  assert(outcomes.every((job) => job.status === "completed"));

  invalidOutput = true;
  const invalidQueued = await service.createJob(
    analysis.analysisId,
    "audio",
    analysis.audioOptions[0].formatKey
  );
  const invalid = await waitForJob(service, invalidQueued.jobId, ["completed", "failed"]);
  assert.equal(invalid.status, "failed");
  assert.equal(invalid.error.code, "INVALID_MEDIA");
  assert.deepEqual(convertedSources, [".m4a", ".webm", ".webm"]);
  assert.deepEqual(probePhases, [
    "source",
    "final_mp3",
    "source",
    "final_mp3",
    "source",
    "final_mp3",
  ]);
});

test("rejects foreign format keys and cleans oversized download workspaces", async (t) => {
  const service = createService({
    config: { maxDownloadBytes: 4 },
    downloadFormat: async (_url, _selector, workspace, { signal }) => {
      const filePath = path.join(workspace.directory, "download-137.mp4");
      await fs.writeFile(filePath, "too large");
      return new Promise((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new MediaError("PROCESSING_CANCELLED", "The media job was cancelled.")),
          { once: true }
        );
      });
    },
    probeMedia: async () => ({ duration: 60, video: {}, audio: null }),
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  await assert.rejects(
    service.createJob(analysis.analysisId, "video", "f".repeat(32)),
    { code: "INVALID_FORMAT" }
  );
  const job = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const failed = await waitForJob(service, job.jobId, ["failed"]);
  assert.equal(failed.error.code, "OUTPUT_TOO_LARGE");
  await assert.rejects(
    fs.stat(path.join(service.tempRoot, job.jobId)),
    { code: "ENOENT" }
  );
});

test("keeps the workspace error when the workspace directory is missing", async (t) => {
  const logCalls = [];
  t.mock.method(console, "error", (...args) => {
    logCalls.push(args);
  });
  const service = createService({
    downloadFormat: async (_url, _selector, workspace, { signal }) => {
      await fs.rm(workspace.directory, { recursive: true, force: true });
      return new Promise((resolve, reject) => {
        const abort = () => reject(new Error("download aborted"));
        if (signal.aborted) {
          abort();
          return;
        }
        signal.addEventListener("abort", abort, { once: true });
      });
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const queued = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const failed = await waitForJob(service, queued.jobId, ["failed"]);

  assert.deepEqual(failed.error, {
    code: "PROCESSING_FAILED",
    message: "The media workspace could not be checked.",
  });
  const diagnostic = logCalls.find(
    ([message]) => message === "YouTube media workspace check failed:"
  );
  assert(diagnostic);
  assert.deepEqual(Object.keys(diagnostic[1]).sort(), [
    "errno",
    "errorCode",
    "errorName",
    "operation",
    "stage",
    "syscall",
  ]);
  assert.equal(diagnostic[1].operation, "getWorkspaceSize");
  assert.equal(diagnostic[1].stage, "downloading");
  assert.equal(diagnostic[1].errorName, "Error");
  assert.equal(diagnostic[1].errorCode, "ENOENT");
  assert(Number.isInteger(diagnostic[1].errno));
  assert.equal(diagnostic[1].syscall, "lstat");
  assert.equal(JSON.stringify(diagnostic).includes(require("node:os").tmpdir()), false);
});

test("continues monitoring when a listed download file disappears before lstat", async (t) => {
  const originalLstat = fs.lstat.bind(fs);
  const originalReaddir = fs.readdir.bind(fs);
  const originalUnlink = fs.unlink.bind(fs);
  let workspaceDirectory;
  let targetPath;
  let removedAfterRead = false;
  let resolveRacedLstat;
  const racedLstat = new Promise((resolve) => {
    resolveRacedLstat = resolve;
  });

  t.mock.method(fs, "readdir", async (directory, options) => {
    const entries = await originalReaddir(directory, options);
    if (
      workspaceDirectory &&
      options &&
      options.withFileTypes &&
      path.resolve(directory) === path.resolve(workspaceDirectory) &&
      !removedAfterRead
    ) {
      await originalUnlink(targetPath);
      removedAfterRead = true;
    }
    return entries;
  });
  t.mock.method(fs, "lstat", async (target, ...args) => {
    if (removedAfterRead && target === targetPath) {
      try {
        return await originalLstat(target, ...args);
      } catch (error) {
        if (error.code === "ENOENT") {
          resolveRacedLstat();
        }
        throw error;
      }
    }
    return originalLstat(target, ...args);
  });

  const service = createService({
    downloadFormat: async (_url, _selector, workspace) => {
      workspaceDirectory = workspace.directory;
      targetPath = path.join(workspace.directory, "download-137.mp4");
      await fs.writeFile(targetPath, "mock-media");
      await racedLstat;
      await fs.writeFile(targetPath, "mock-media");
      return { printedPath: targetPath };
    },
    probeMedia: async () => ({
      duration: 60,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      filenameMetadata: { majorBrand: "isom" },
      video: { codec: "h264", height: 1080 },
      audio: { codec: "aac" },
    }),
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const queued = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const completed = await waitForJob(service, queued.jobId, ["completed", "failed"]);

  assert.equal(removedAfterRead, true);
  assert.equal(completed.status, "completed");
  assert.equal(completed.outputs.video.status, "ready");
});

test("fails closed when the printed candidate disappears despite valid alternatives", async (t) => {
  const discoveryCalls = captureOutputDiscovery(t);
  let workspaceDirectory;
  let workspaceWasValidated = false;
  const originalLstat = fs.lstat.bind(fs);
  t.mock.method(fs, "lstat", async (target, ...args) => {
    if (target === workspaceDirectory) {
      workspaceWasValidated = true;
    }
    return originalLstat(target, ...args);
  });
  const failed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      workspaceDirectory = workspace.directory;
      const printedPath = path.join(workspace.directory, "download-137.mp4");
      await fs.writeFile(printedPath, "mock-media");
      await fs.unlink(printedPath);
      await fs.writeFile(path.join(workspace.directory, "download-video.mp4"), "video");
      await fs.writeFile(path.join(workspace.directory, "download-audio.m4a"), "audio");
      return { printedPath };
    },
  });

  assert.equal(workspaceWasValidated, true);
  assert.equal(failed.status, "failed");
  assert.deepEqual(failed.error, {
    code: "INVALID_MEDIA",
    message: "The downloaded output could not be validated.",
  });
  assertOutputDiscovery(
    discoveryCalls,
    {
      printedPathProvided: true,
      candidatesExamined: 1,
      validCandidates: 0,
      rejectedCandidates: 1,
      rejectionReasons: {
        missing: 1,
        empty: 0,
        disallowed_extension: 0,
        not_regular_file: 0,
        symlink: 0,
      },
      fallbackScanUsed: false,
      printedPathDiagnostics: {
        isAbsolute: true,
        resolvesInsideWorkspace: true,
        workspaceExists: true,
        workspaceFileCategories: {
          downloadFilesWithAllowedExtension: 2,
          downloadFilesWithOtherExtension: 0,
          otherRegularFiles: 0,
          directories: 0,
          symlinks: 0,
          otherEntries: 0,
        },
        workspaceFileCountsByAllowedExtension: {
          ".mp4": 1,
          ".m4a": 1,
          ".webm": 0,
          ".mkv": 0,
          ".mov": 0,
          ".3gp": 0,
          ".mp3": 0,
          ".opus": 0,
        },
        printedBasenameMatchesWorkspaceEntry: false,
        printedExtensionMatchesWorkspaceFile: true,
        workspaceFileCategoryScanErrorCode: null,
      },
    },
    [
      workspaceDirectory,
      "download-137.mp4",
      "download-video.mp4",
      "download-audio.m4a",
    ]
  );
});

test("preserves failure when a printed candidate's workspace is missing", async (t) => {
  const failed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      const printedPath = path.join(workspace.directory, "download-137.mp4");
      await fs.rm(workspace.directory, { recursive: true, force: true });
      return { printedPath };
    },
  });

  assert.equal(failed.status, "failed");
  assert.deepEqual(failed.error, {
    code: "PROCESSING_FAILED",
    message: "The media job could not be completed.",
  });
});

test("uses a valid printed output despite additional valid workspace files", async (t) => {
  const discoveryCalls = captureOutputDiscovery(t);
  let workspaceDirectory;
  let printedPath;
  let probedPath;
  const completed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      workspaceDirectory = workspace.directory;
      printedPath = path.join(workspace.directory, "download-final.mp4");
      await fs.writeFile(printedPath, "final");
      await fs.writeFile(path.join(workspace.directory, "download-video.mp4"), "video");
      await fs.writeFile(path.join(workspace.directory, "download-audio.m4a"), "audio");
      return { printedPath };
    },
    probeMedia: async (filePath) => {
      probedPath = filePath;
      return {
        duration: 60,
        container: "mov,mp4,m4a,3gp,3g2,mj2",
        filenameMetadata: { majorBrand: "isom" },
        video: { codec: "h264", height: 1080 },
        audio: { codec: "aac" },
      };
    },
  });

  assert.equal(completed.status, "completed");
  assert.equal(probedPath, printedPath);
  assertOutputDiscovery(
    discoveryCalls,
    {
      printedPathProvided: true,
      candidatesExamined: 1,
      validCandidates: 1,
      rejectedCandidates: 0,
      rejectionReasons: {
        missing: 0,
        empty: 0,
        disallowed_extension: 0,
        not_regular_file: 0,
        symlink: 0,
      },
      fallbackScanUsed: false,
    },
    [
      workspaceDirectory,
      "download-final.mkv",
      "download-video.mp4",
      "download-audio.m4a",
    ]
  );
});

test("does not suppress EACCES while validating the printed candidate", async (t) => {
  const originalLstat = fs.lstat.bind(fs);
  let printedPath;
  t.mock.method(fs, "lstat", async (target, ...args) => {
    if (target === printedPath) {
      const error = new Error("access denied");
      error.code = "EACCES";
      error.errno = -13;
      error.syscall = "lstat";
      throw error;
    }
    return originalLstat(target, ...args);
  });

  const failed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      printedPath = path.join(workspace.directory, "download-137.mp4");
      await fs.writeFile(printedPath, "mock-media");
      return { printedPath };
    },
  });

  assert.equal(failed.status, "failed");
  assert.deepEqual(failed.error, {
    code: "PROCESSING_FAILED",
    message: "The media job could not be completed.",
  });
});

test("does not accept unrelated files during the fresh output scan", async (t) => {
  const failed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      await fs.writeFile(path.join(workspace.directory, "unrelated.mp4"), "mock-media");
      await fs.writeFile(path.join(workspace.directory, "download-temp.part"), "partial");
      return { printedPath: "" };
    },
  });

  assert.equal(failed.status, "failed");
  assert.deepEqual(failed.error, {
    code: "INVALID_MEDIA",
    message: "The downloaded output could not be validated.",
  });
});

test("logs an empty output candidate without exposing its path", async (t) => {
  const discoveryCalls = captureOutputDiscovery(t);
  let workspaceDirectory;
  const failed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      workspaceDirectory = workspace.directory;
      const printedPath = path.join(workspace.directory, "download-empty.mp4");
      await fs.writeFile(printedPath, Buffer.alloc(0));
      return { printedPath };
    },
  });

  assert.equal(failed.error.code, "INVALID_MEDIA");
  assertOutputDiscovery(
    discoveryCalls,
    {
      printedPathProvided: true,
      candidatesExamined: 1,
      validCandidates: 0,
      rejectedCandidates: 1,
      rejectionReasons: {
        missing: 0,
        empty: 1,
        disallowed_extension: 0,
        not_regular_file: 0,
        symlink: 0,
      },
      fallbackScanUsed: false,
    },
    [workspaceDirectory, "download-empty.mp4"]
  );
});

test("logs a disallowed extension without exposing it", async (t) => {
  const discoveryCalls = captureOutputDiscovery(t);
  let workspaceDirectory;
  const failed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      workspaceDirectory = workspace.directory;
      const printedPath = path.join(workspace.directory, "download-output.avi");
      await fs.writeFile(printedPath, "mock-media");
      return { printedPath };
    },
  });

  assert.equal(failed.error.code, "INVALID_MEDIA");
  assertOutputDiscovery(
    discoveryCalls,
    {
      printedPathProvided: true,
      candidatesExamined: 1,
      validCandidates: 0,
      rejectedCandidates: 1,
      rejectionReasons: {
        missing: 0,
        empty: 0,
        disallowed_extension: 1,
        not_regular_file: 0,
        symlink: 0,
      },
      fallbackScanUsed: false,
    },
    [workspaceDirectory, "download-output.avi", ".avi"]
  );
});

test("logs multiple valid output candidates without exposing filenames", async (t) => {
  const discoveryCalls = captureOutputDiscovery(t);
  let workspaceDirectory;
  const failed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      workspaceDirectory = workspace.directory;
      await fs.writeFile(path.join(workspace.directory, "download-one.mp4"), "mock-one");
      await fs.writeFile(path.join(workspace.directory, "download-two.mkv"), "mock-two");
      return { printedPath: "" };
    },
  });

  assert.equal(failed.error.code, "INVALID_MEDIA");
  assertOutputDiscovery(
    discoveryCalls,
    {
      printedPathProvided: false,
      candidatesExamined: 2,
      validCandidates: 2,
      rejectedCandidates: 0,
      rejectionReasons: {
        missing: 0,
        empty: 0,
        disallowed_extension: 0,
        not_regular_file: 0,
        symlink: 0,
      },
      fallbackScanUsed: true,
    },
    [workspaceDirectory, "download-one.mp4", "download-two.mkv"]
  );
});

test("uses the fallback scan when no printed path has exactly one valid candidate", async (t) => {
  const discoveryCalls = captureOutputDiscovery(t);
  let workspaceDirectory;
  const completed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      workspaceDirectory = workspace.directory;
      await fs.writeFile(path.join(workspace.directory, "download-only.mp4"), "mock-media");
      return { printedPath: "" };
    },
    probeMedia: async () => ({
      duration: 60,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      filenameMetadata: { majorBrand: "isom" },
      video: { codec: "h264", height: 1080 },
      audio: { codec: "aac" },
    }),
  });

  assert.equal(completed.status, "completed");
  assertOutputDiscovery(
    discoveryCalls,
    {
      printedPathProvided: false,
      candidatesExamined: 1,
      validCandidates: 1,
      rejectedCandidates: 0,
      rejectionReasons: {
        missing: 0,
        empty: 0,
        disallowed_extension: 0,
        not_regular_file: 0,
        symlink: 0,
      },
      fallbackScanUsed: true,
    },
    [workspaceDirectory, "download-only.mp4"]
  );
});

test("logs exactly one valid output candidate without exposing its filename", async (t) => {
  const discoveryCalls = captureOutputDiscovery(t);
  let workspaceDirectory;
  const completed = await runVideoJob(t, {
    downloadFormat: async (_url, _selector, workspace) => {
      workspaceDirectory = workspace.directory;
      const printedPath = path.join(workspace.directory, "download-one.mp4");
      await fs.writeFile(printedPath, "mock-media");
      return { printedPath };
    },
    probeMedia: async () => ({
      duration: 60,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      filenameMetadata: { majorBrand: "isom" },
      video: { codec: "h264", height: 1080 },
      audio: { codec: "aac" },
    }),
  });

  assert.equal(completed.status, "completed");
  assertOutputDiscovery(
    discoveryCalls,
    {
      printedPathProvided: true,
      candidatesExamined: 1,
      validCandidates: 1,
      rejectedCandidates: 0,
      rejectionReasons: {
        missing: 0,
        empty: 0,
        disallowed_extension: 0,
        not_regular_file: 0,
        symlink: 0,
      },
      fallbackScanUsed: false,
    },
    [workspaceDirectory, "download-one.mp4"]
  );
});

test("preserves workspace failure behavior for other filesystem errors", async (t) => {
  const logCalls = [];
  const originalReaddir = fs.readdir.bind(fs);
  let workspaceDirectory;
  t.mock.method(console, "error", (...args) => {
    logCalls.push(args);
  });
  t.mock.method(fs, "readdir", async (directory, options) => {
    if (
      workspaceDirectory &&
      path.resolve(directory) === path.resolve(workspaceDirectory) &&
      !options
    ) {
      const error = new Error("access denied");
      error.code = "EACCES";
      error.errno = -13;
      error.syscall = "readdir";
      throw error;
    }
    return originalReaddir(directory, options);
  });

  const service = createService({
    downloadFormat: async (_url, _selector, workspace, { signal }) => {
      workspaceDirectory = workspace.directory;
      return new Promise((_resolve, reject) => {
        const abort = () => reject(new Error("download aborted"));
        if (signal.aborted) {
          abort();
          return;
        }
        signal.addEventListener("abort", abort, { once: true });
      });
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const queued = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const failed = await waitForJob(service, queued.jobId, ["failed"]);

  assert.deepEqual(failed.error, {
    code: "PROCESSING_FAILED",
    message: "The media workspace could not be checked.",
  });
  const diagnostic = logCalls.find(
    ([message]) => message === "YouTube media workspace check failed:"
  );
  assert(diagnostic);
  assert.equal(diagnostic[1].errorCode, "EACCES");
  assert.equal(diagnostic[1].syscall, "readdir");
  assert.equal(diagnostic[1].operation, "getWorkspaceSize");
});

test("logs sanitized processing diagnostics and preserves the generic job error", async (t) => {
  const logCalls = [];
  t.mock.method(console, "error", (...args) => {
    logCalls.push(args);
  });
  const service = createService({
    downloadFormat: async () => {
      const error = new Error("PRIVATE message https://private.example/path C:\\private\\workspace");
      error.code = "EIO";
      error.errno = -5;
      error.syscall = "open";
      error.diagnostics = {
        kind: "stream",
        errorCode: "EIO",
        syscall: "read",
        exitCode: null,
        signal: null,
        stderrExcerpt: "PRIVATE token=abc https://private.example/path C:\\private\\workspace",
      };
      throw error;
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const queued = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const failed = await waitForJob(service, queued.jobId, ["failed"]);

  assert.deepEqual(failed.error, {
    code: "PROCESSING_FAILED",
    message: "The media job could not be completed.",
  });
  const diagnostic = logCalls.find(
    ([message]) => message === "YouTube media job processing failed:"
  );
  assert(diagnostic);
  assert.deepEqual(diagnostic[1], {
    stage: "downloading",
    errorName: "Error",
    errorCode: "EIO",
    errno: -5,
    syscall: "open",
    diagnosticKind: "stream",
    diagnosticCode: "EIO",
    diagnosticSyscall: "read",
    exitCode: null,
    signal: null,
  });
  assert.equal(JSON.stringify(diagnostic).includes("PRIVATE"), false);
  assert.equal(JSON.stringify(diagnostic).includes("private.example"), false);
  assert.equal(JSON.stringify(diagnostic).includes("C:\\\\"), false);
});

test("logs rejected processJob diagnostics and preserves the scheduler fallback error", async (t) => {
  const logCalls = [];
  t.mock.method(console, "error", (...args) => {
    logCalls.push(args);
  });
  const service = createService({
    createWorkspace: async () => {
      const error = new Error("PRIVATE workspace path");
      error.code = "EACCES";
      error.errno = -13;
      error.syscall = "mkdir";
      throw error;
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const queued = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const failed = await waitForJob(service, queued.jobId, ["failed"]);

  assert.deepEqual(failed.error, {
    code: "PROCESSING_FAILED",
    message: "The media job could not be completed.",
  });
  const diagnostic = logCalls.find(
    ([message]) => message === "YouTube media job processing failed:"
  );
  assert(diagnostic);
  assert.deepEqual(diagnostic[1], {
    stage: "queued",
    errorName: "Error",
    errorCode: "EACCES",
    errno: -13,
    syscall: "mkdir",
  });
  assert.equal(JSON.stringify(diagnostic).includes("PRIVATE"), false);
});

test("reserves aggregate workspace quota for jobs and accounts for orphaned workspaces", async (t) => {
  const service = createService({
    config: {
      maxOutputBytes: 500,
      maxDownloadBytes: 500,
      maxWorkspaceBytes: 1000,
      maxAggregateWorkspaceBytes: 4000,
    },
  });
  const orphanId = "e".repeat(64);
  const orphanDirectory = path.join(service.tempRoot, orphanId);
  await fs.mkdir(orphanDirectory, { recursive: true });
  await fs.writeFile(path.join(orphanDirectory, "orphan.bin"), Buffer.alloc(3500));
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  await assert.rejects(
    service.createJob(analysis.analysisId, "video", analysis.videoOptions[0].formatKey),
    { code: "WORKSPACE_LIMIT" }
  );
});

test("cancels an active download and removes its workspace", async (t) => {
  const service = createService({
    downloadFormat: async (_url, _selector, _workspace, options) =>
      new Promise((_resolve, reject) => {
        const abort = () =>
          reject(new MediaError("PROCESSING_CANCELLED", "The media job was cancelled."));
        if (options.signal.aborted) {
          abort();
          return;
        }
        options.signal.addEventListener(
          "abort",
          abort,
          { once: true }
        );
      }),
    probeMedia: async () => ({ duration: 60, video: {}, audio: null }),
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const job = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  await waitForJob(service, job.jobId, ["processing"]);
  await service.cancelJob(job.jobId);
  const cancelled = await waitForJob(service, job.jobId, ["cancelled"]);
  assert.equal(cancelled.error.code, "CANCELLED");
  await assert.rejects(
    fs.stat(path.join(service.tempRoot, job.jobId)),
    { code: "ENOENT" }
  );
});

test("completes YouTube MP3 and MP4 jobs through real probeMedia and FFmpeg conversion without duration fallback", async (t) => {
  const ffmpegBin = process.env.FFMPEG_PATH || "ffmpeg";
  const ffprobeBin = process.env.FFPROBE_PATH || "ffprobe";
  assert.equal(
    spawnSync(ffmpegBin, ["-version"], { stdio: "ignore" }).status,
    0,
    "ffmpeg must be available"
  );
  assert.equal(
    spawnSync(ffprobeBin, ["-version"], { stdio: "ignore" }).status,
    0,
    "ffprobe must be available"
  );

  const fixtureDir = await fs.mkdtemp(path.join(require("node:os").tmpdir(), "downly-yt-real-"));
  t.after(() => fs.rm(fixtureDir, { recursive: true, force: true }));
  const wavFixture = path.join(fixtureDir, "source.wav");
  const mkvFixture = path.join(fixtureDir, "source.mkv");

  assert.equal(
    spawnSync(
      ffmpegBin,
      ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "1.5", wavFixture],
      { stdio: "ignore" }
    ).status,
    0
  );
  assert.equal(
    spawnSync(
      ffmpegBin,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=1920x1080:d=1",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=44100:cl=stereo",
        "-t",
        "1",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-shortest",
        mkvFixture,
      ],
      { stdio: "ignore" }
    ).status,
    0
  );

  const service = createService({
    config: {
      ffmpegPath: ffmpegBin,
      ffprobePath: ffprobeBin,
      maxOutputBytes: 1024 * 1024,
      maxDownloadBytes: 1024 * 1024,
      maxWorkspaceBytes: 4 * 1024 * 1024,
      maxAggregateWorkspaceBytes: 16 * 1024 * 1024,
      jobTimeoutMs: 15000,
      processTimeoutMs: 15000,
    },
    downloadFormat: async (_url, selector, workspace) => {
      const isVideo = selector.includes("+");
      const target = path.join(
        workspace.directory,
        isVideo ? "download-137+140.mkv" : "download-140.m4a"
      );
      await fs.copyFile(isVideo ? mkvFixture : wavFixture, target);
      return { printedPath: target };
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const audioQueued = await service.createJob(
    analysis.analysisId,
    "audio",
    analysis.audioOptions[0].formatKey
  );
  const audioCompleted = await waitForJob(service, audioQueued.jobId, ["completed", "failed"]);
  assert.equal(audioCompleted.status, "completed");
  assert.equal(audioCompleted.outputs.mp3.status, "ready");
  const audioOutput = await service.acquireOutput(audioQueued.jobId, "mp3");
  assert.equal(audioOutput.extension, ".mp3");
  audioOutput.release();

  const videoQueued = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const videoCompleted = await waitForJob(service, videoQueued.jobId, ["completed", "failed"]);
  assert.equal(videoCompleted.status, "completed");
  assert.equal(videoCompleted.outputs.video.status, "ready");
  const videoOutput = await service.acquireOutput(videoQueued.jobId, "video");
  assert.equal(videoOutput.extension, ".mp4");
  videoOutput.release();

  const failingService = createService({
    config: {
      ffmpegPath: ffmpegBin,
      ffprobePath: ffprobeBin,
      maxOutputBytes: 1024 * 1024,
      maxDownloadBytes: 1024 * 1024,
      maxWorkspaceBytes: 4 * 1024 * 1024,
      maxAggregateWorkspaceBytes: 16 * 1024 * 1024,
      jobTimeoutMs: 15000,
      processTimeoutMs: 15000,
    },
    downloadFormat: async (_url, _selector, workspace) => {
      const target = path.join(workspace.directory, "download-140.m4a");
      await fs.copyFile(wavFixture, target);
      return { printedPath: target };
    },
    convertToMp3: async (_input, output) => {
      await fs.writeFile(output, "corrupted mp3 output");
    },
  });
  t.after(async () => {
    await failingService.shutdown();
    await clearAnalysisState();
  });
  const failAnalysis = await failingService.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const failedQueued = await failingService.createJob(
    failAnalysis.analysisId,
    "audio",
    failAnalysis.audioOptions[0].formatKey
  );
  const failedJob = await waitForJob(failingService, failedQueued.jobId, ["completed", "failed"]);
  assert.equal(failedJob.status, "failed");
  assert.equal(failedJob.error.code, "INVALID_MEDIA");
});

test("counts actual retained sizes for completed MP3 jobs and zero for deleted failed/cancelled jobs", async (t) => {
  let failDownload = false;
  const service = createService({
    config: {
      maxOutputBytes: 500,
      maxDownloadBytes: 500,
      maxWorkspaceBytes: 1000,
      maxAggregateWorkspaceBytes: 4000,
      maxRetainedJobs: 4,
    },
    downloadFormat: async (_url, selector, workspace) => {
      if (failDownload) {
        throw new MediaError("YOUTUBE_DOWNLOAD_FAILED", "simulated failure");
      }
      const ext = selector.includes("+") ? ".mp4" : ".m4a";
      const filePath = path.join(workspace.directory, `download-source${ext}`);
      await fs.writeFile(filePath, Buffer.alloc(100));
      return { printedPath: filePath };
    },
    probeMedia: async (filePath) => {
      if (filePath.endsWith(".mp4")) {
        return {
          duration: 60,
          container: "mov,mp4,m4a,3gp,3g2,mj2",
          filenameMetadata: { majorBrand: "isom" },
          video: { codec: "h264", height: 1080 },
          audio: { codec: "aac" },
        };
      }
      if (filePath.endsWith(".mp3")) {
        return { duration: 60, container: "mp3", video: null, audio: { codec: "mp3" } };
      }
      return {
        duration: 60,
        container: "mov,mp4,m4a,3gp,3g2,mj2",
        video: null,
        audio: { codec: "aac" },
      };
    },
    convertToMp3: async (_input, output) => {
      await fs.writeFile(output, Buffer.alloc(50));
    },
    convertToMp4: async (_input, output) => {
      await fs.writeFile(output, Buffer.alloc(200));
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  // Seed an unexpired orphaned workspace (500 bytes): previously 3 completed jobs + 1 new job
  // hit 500 + 4 * 1000 > 4000 (WORKSPACE_LIMIT).
  const orphanDir = path.join(service.tempRoot, "f".repeat(64));
  await fs.mkdir(orphanDir, { recursive: true });
  await fs.writeFile(path.join(orphanDir, "orphan.bin"), Buffer.alloc(500));

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  for (let i = 0; i < 3; i += 1) {
    const queued = await service.createJob(
      analysis.analysisId,
      "audio",
      analysis.audioOptions[0].formatKey
    );
    const completed = await waitForJob(service, queued.jobId, ["completed", "failed"]);
    assert.equal(completed.status, "completed");
  }

  const videoQueued = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const videoCompleted = await waitForJob(service, videoQueued.jobId, ["completed", "failed"]);
  assert.equal(videoCompleted.status, "completed");

  // Also verify failed and cancelled jobs with deleted workspaces count 0 bytes.
  const tightService = createService({
    config: {
      maxOutputBytes: 500,
      maxDownloadBytes: 500,
      maxWorkspaceBytes: 1000,
      maxAggregateWorkspaceBytes: 2000,
      maxRetainedJobs: 4,
      maxConcurrentJobs: 1,
    },
    downloadFormat: async (_url, _selector, workspace, options) => {
      if (failDownload) {
        throw new MediaError("YOUTUBE_DOWNLOAD_FAILED", "simulated failure");
      }
      const filePath = path.join(workspace.directory, "download-source.mp4");
      await fs.writeFile(filePath, Buffer.alloc(100));
      if (options.signal) {
        return new Promise((_resolve, reject) => {
          const abort = () =>
            reject(new MediaError("PROCESSING_CANCELLED", "The media job was cancelled."));
          if (options.signal.aborted) {
            abort();
            return;
          }
          options.signal.addEventListener("abort", abort, { once: true });
        });
      }
      return { printedPath: filePath };
    },
    probeMedia: async () => ({
      duration: 60,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      filenameMetadata: { majorBrand: "isom" },
      video: { codec: "h264", height: 1080 },
      audio: { codec: "aac" },
    }),
  });
  t.after(async () => {
    await tightService.shutdown();
    await clearAnalysisState();
  });

  const tightOrphanDir = path.join(tightService.tempRoot, "a".repeat(64));
  await fs.mkdir(tightOrphanDir, { recursive: true });
  await fs.writeFile(path.join(tightOrphanDir, "orphan.bin"), Buffer.alloc(1000));

  failDownload = true;
  const failedJobQueued = await tightService.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const failedState = await waitForJob(tightService, failedJobQueued.jobId, ["failed"]);
  assert.equal(failedState.status, "failed");

  failDownload = false;
  const activeToCancel = await tightService.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  await waitForJob(tightService, activeToCancel.jobId, ["processing"]);
  await tightService.cancelJob(activeToCancel.jobId);
  const cancelledState = await waitForJob(tightService, activeToCancel.jobId, ["cancelled"]);
  assert.equal(cancelledState.status, "cancelled");

  // 1000 (orphan) + 0 (failed) + 0 (cancelled) + 1000 (new job) === 2000 <= 2000 -> succeeds.
  const thirdJob = await tightService.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  assert(["queued", "processing"].includes(thirdJob.status));
});

test("counts a failed job's undeleted workspace as an orphan", async (t) => {
  let failedWorkspace;
  const originalRm = fs.rm.bind(fs);
  t.mock.method(fs, "rm", async (target, ...args) => {
    if (failedWorkspace && path.resolve(target) === path.resolve(failedWorkspace)) {
      const error = new Error("simulated workspace cleanup failure");
      error.code = "EACCES";
      throw error;
    }
    return originalRm(target, ...args);
  });
  const service = createService({
    config: {
      maxOutputBytes: 500,
      maxDownloadBytes: 500,
      maxWorkspaceBytes: 1000,
      maxAggregateWorkspaceBytes: 1500,
      maxRetainedJobs: 4,
    },
    downloadFormat: async (_url, _selector, workspace) => {
      failedWorkspace = workspace.directory;
      await fs.writeFile(path.join(workspace.directory, "leftover.mp4"), Buffer.alloc(600));
      throw new MediaError("YOUTUBE_DOWNLOAD_FAILED", "simulated failure");
    },
  });
  t.after(async () => {
    await service.shutdown();
    await clearAnalysisState();
  });

  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const queued = await service.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  const failed = await waitForJob(service, queued.jobId, ["failed"]);
  assert.equal(failed.status, "failed");
  assert((await fs.stat(failedWorkspace)).isDirectory());

  await assert.rejects(
    service.createJob(analysis.analysisId, "video", analysis.videoOptions[0].formatKey),
    { code: "WORKSPACE_LIMIT" }
  );
});

test("reserves full maxWorkspaceBytes for active/queued/creating jobs and rejects excessive completed usage", async (t) => {
  let releaseProcessing;
  const processingGate = new Promise((resolve) => {
    releaseProcessing = resolve;
  });
  const activeService = createService({
    config: {
      maxOutputBytes: 500,
      maxDownloadBytes: 500,
      maxWorkspaceBytes: 1000,
      maxAggregateWorkspaceBytes: 2500,
      maxRetainedJobs: 4,
      maxConcurrentJobs: 1,
    },
    downloadFormat: async (_url, _selector, workspace) => {
      const filePath = path.join(workspace.directory, "download-source.mp4");
      await fs.writeFile(filePath, Buffer.alloc(10));
      await processingGate;
      return { printedPath: filePath };
    },
    probeMedia: async () => ({
      duration: 60,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      filenameMetadata: { majorBrand: "isom" },
      video: { codec: "h264", height: 1080 },
      audio: { codec: "aac" },
    }),
  });
  t.after(async () => {
    releaseProcessing();
    await activeService.shutdown();
    await clearAnalysisState();
  });

  const analysis = await activeService.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const j1 = await activeService.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );
  await waitForJob(activeService, j1.jobId, ["processing"]);
  await activeService.createJob(
    analysis.analysisId,
    "video",
    analysis.videoOptions[0].formatKey
  );

  // Active (1000) + queued (1000) + creatingJobs (1000) = 3000 > 2500 even though only 10 bytes are on disk.
  await assert.rejects(
    activeService.createJob(analysis.analysisId, "video", analysis.videoOptions[0].formatKey),
    { code: "WORKSPACE_LIMIT" }
  );
  releaseProcessing();

  // Verify creatingJobs reservation alone plus orphaned bytes enforces aggregate limit.
  const creatingService = createService({
    config: {
      maxOutputBytes: 500,
      maxDownloadBytes: 500,
      maxWorkspaceBytes: 1000,
      maxAggregateWorkspaceBytes: 2000,
      maxRetainedJobs: 4,
    },
  });
  t.after(async () => {
    await creatingService.shutdown();
  });
  const orphanDir = path.join(creatingService.tempRoot, "b".repeat(64));
  await fs.mkdir(orphanDir, { recursive: true });
  await fs.writeFile(path.join(orphanDir, "orphan.bin"), Buffer.alloc(1500));
  await assert.rejects(
    creatingService.createJob(analysis.analysisId, "video", analysis.videoOptions[0].formatKey),
    { code: "WORKSPACE_LIMIT" }
  );

  // Verify genuinely excessive completed disk usage still blocks new jobs.
  const largeCompletedService = createService({
    config: {
      maxOutputBytes: 1800,
      maxDownloadBytes: 1800,
      maxWorkspaceBytes: 2000,
      maxAggregateWorkspaceBytes: 4000,
      maxRetainedJobs: 4,
    },
    downloadFormat: async (_url, _selector, workspace) => {
      const filePath = path.join(workspace.directory, "download-source.m4a");
      await fs.writeFile(filePath, Buffer.alloc(1600));
      return { printedPath: filePath };
    },
    probeMedia: async (filePath) =>
      filePath.endsWith(".mp3")
        ? { duration: 60, container: "mp3", video: null, audio: { codec: "mp3" } }
        : {
            duration: 60,
            container: "mov,mp4,m4a,3gp,3g2,mj2",
            video: null,
            audio: { codec: "aac" },
          },
    convertToMp3: async (_input, output) => {
      await fs.writeFile(output, Buffer.alloc(1600));
    },
  });
  t.after(async () => {
    await largeCompletedService.shutdown();
  });

  for (let i = 0; i < 2; i += 1) {
    const queued = await largeCompletedService.createJob(
      analysis.analysisId,
      "audio",
      analysis.audioOptions[0].formatKey
    );
    const completed = await waitForJob(largeCompletedService, queued.jobId, ["completed", "failed"]);
    assert.equal(completed.status, "completed");
  }
  // 1600 + 1600 + 2000 (new job) = 5200 > 4000 -> must reject.
  await assert.rejects(
    largeCompletedService.createJob(
      analysis.analysisId,
      "audio",
      analysis.audioOptions[0].formatKey
    ),
    { code: "WORKSPACE_LIMIT" }
  );
});

test("prevents concurrent job creation from bypassing aggregate limits and isolates test workspaces", async (t) => {
  const realTempRoot = path.join(os.tmpdir(), "downly-media-jobs");
  const beforeEntries = new Set(
    fsSync.existsSync(realTempRoot) ? await fs.readdir(realTempRoot) : []
  );

  let releaseJobs;
  const gate = new Promise((resolve) => {
    releaseJobs = resolve;
  });
  const service = createService({
    config: {
      maxOutputBytes: 500,
      maxDownloadBytes: 500,
      maxWorkspaceBytes: 1000,
      maxAggregateWorkspaceBytes: 2500,
      maxRetainedJobs: 4,
      maxConcurrentJobs: 2,
    },
    downloadFormat: async (_url, _selector, workspace) => {
      const filePath = path.join(workspace.directory, "download-source.mp4");
      await fs.writeFile(filePath, Buffer.alloc(10));
      await gate;
      return { printedPath: filePath };
    },
    probeMedia: async () => ({
      duration: 60,
      container: "mov,mp4,m4a,3gp,3g2,mj2",
      filenameMetadata: { majorBrand: "isom" },
      video: { codec: "h264", height: 1080 },
      audio: { codec: "aac" },
    }),
  });
  t.after(async () => {
    releaseJobs();
    await service.shutdown();
    await clearAnalysisState();
  });

  assert.notEqual(path.resolve(service.tempRoot), path.resolve(realTempRoot));
  const analysis = await service.analyze(`https://www.youtube.com/watch?v=${VIDEO_ID}`);
  const results = await Promise.allSettled([
    service.createJob(analysis.analysisId, "video", analysis.videoOptions[0].formatKey),
    service.createJob(analysis.analysisId, "video", analysis.videoOptions[0].formatKey),
    service.createJob(analysis.analysisId, "video", analysis.videoOptions[0].formatKey),
  ]);

  const fulfilled = results.filter((entry) => entry.status === "fulfilled");
  const rejected = results.filter((entry) => entry.status === "rejected");
  assert.equal(fulfilled.length, 2);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, "WORKSPACE_LIMIT");

  releaseJobs();
  for (const entry of fulfilled) {
    await waitForJob(service, entry.value.jobId, ["completed", "failed"]);
  }

  const isolatedRoot = service.tempRoot;
  assert.equal(fsSync.existsSync(isolatedRoot), true);
  await service.shutdown();
  await assert.rejects(fs.stat(isolatedRoot), { code: "ENOENT" });

  const afterEntries = new Set(
    fsSync.existsSync(realTempRoot) ? await fs.readdir(realTempRoot) : []
  );
  assert.deepEqual([...afterEntries], [...beforeEntries]);
});
