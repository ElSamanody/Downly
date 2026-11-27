const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const { convertToMp3 } = require("./mediaConvertService");
const { probeMedia } = require("./mediaProbeService");
const { fetchDirectMedia } = require("./sourceFetchService");
const { MediaError } = require("../utils/mediaErrors");
const { SafeUrlError } = require("../utils/safeUrl");
const {
  cleanupExpiredWorkspaces,
  cleanupWorkspace,
  createTempFilePath,
  createWorkspace,
} = require("../utils/safeTempFiles");

const JOB_TTL_MS = 60 * 60 * 1000;
const MAX_CONCURRENT_JOBS = 2;
const MAX_RETAINED_JOBS = 4;

const jobs = new Map();
const queue = [];
const activeJobIds = new Set();
let activeJobs = 0;
let cleanupPromise = null;

function setStage(job, stage, progress = null) {
  job.status = stage;
  job.stage = stage;
  job.progress = progress;
}

function safeFailure(error) {
  if (error instanceof MediaError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof SafeUrlError) {
    return {
      code: error.code === "INVALID_URL" ? "UNSAFE_URL" : error.code,
      message: "The destination is not allowed.",
    };
  }
  if (error && error.code === "UNSAFE_URL") {
    return { code: "UNSAFE_URL", message: "The destination is not allowed." };
  }
  if (error && error.code === "ENOSPC") {
    return { code: "PROCESSING_FAILED", message: "There is not enough temporary storage available." };
  }
  return {
    code: "PROCESSING_FAILED",
    message: "The media job could not be completed.",
  };
}

function logSafely(...args) {
  try {
    console.error(...args);
    return true;
  } catch {
    return false;
  }
}

function safeLogCode(value) {
  return typeof value === "string" && /^[A-Z0-9_]{1,64}$/.test(value) ? value : null;
}

function safeProcessingDetails(error) {
  const details = {};
  try {
    const errorCode = safeLogCode(error && error.code);
    if (errorCode) {
      details.errorCode = errorCode;
    }

    const diagnostics = error && error.diagnostics;
    if (!diagnostics || typeof diagnostics !== "object") {
      return details;
    }

    if (["spawn", "stream", "exit", "timeout", "output_limit"].includes(diagnostics.kind)) {
      details.kind = diagnostics.kind;
    }
    const diagnosticCode = safeLogCode(diagnostics.errorCode);
    if (diagnosticCode) {
      details.diagnosticCode = diagnosticCode;
    }
    if (
      typeof diagnostics.syscall === "string" &&
      /^(?:[a-zA-Z_]{1,32}|spawn [a-zA-Z0-9._+-]{1,64})$/.test(diagnostics.syscall)
    ) {
      details.syscall = diagnostics.syscall;
    }
    if (Number.isInteger(diagnostics.exitCode) || diagnostics.exitCode === null) {
      details.exitCode = diagnostics.exitCode;
    }
    if (
      diagnostics.signal === null ||
      (typeof diagnostics.signal === "string" && /^SIG[A-Z0-9]+$/.test(diagnostics.signal))
    ) {
      details.signal = diagnostics.signal;
    }
    if (typeof diagnostics.stderrExcerpt === "string") {
      details.stderrExcerpt = diagnostics.stderrExcerpt.slice(0, 2000);
    }
  } catch {
    details.diagnosticFields = "unavailable";
  }
  return details;
}

function setFailedState(job, failure) {
  job.sourceUrl = null;
  job.error = failure;
  setStage(job, "failed", null);
  job.expiresAt = Date.now() + JOB_TTL_MS;
  for (const output of Object.values(job.outputs)) {
    output.status = "failed";
  }
  job.outputFiles = {};
}

async function failJobSafely(job, error) {
  logSafely("Media job processing failed:", {
    jobId: job.jobId,
    stage: job.stage,
    ...safeProcessingDetails(error),
  });

  let failure = {
    code: "PROCESSING_FAILED",
    message: "The media job could not be completed.",
  };

  try {
    failure = safeFailure(error);
    setFailedState(job, failure);
  } catch {
    try {
      setFailedState(job, failure);
    } catch {
      logSafely("Media job failure state could not be recorded.");
    }
  }

  let workspace;
  try {
    workspace = job.workspace;
  } catch {
    logSafely("Media job workspace could not be inspected.");
  }
  if (workspace) {
    try {
      await cleanupWorkspace(workspace);
      if (job.workspace === workspace) {
        job.workspace = null;
      }
    } catch {
      logSafely("Media temporary-file cleanup failed.");
    }
  }
}

function releaseActiveJob(jobId) {
  if (activeJobIds.delete(jobId)) {
    activeJobs -= 1;
  }
}

function scheduleJobs() {
  while (activeJobs < MAX_CONCURRENT_JOBS && queue.length > 0) {
    const job = queue.shift();
    if (!jobs.has(job.jobId) || job.status !== "queued") {
      continue;
    }

    activeJobs += 1;
    activeJobIds.add(job.jobId);
    job.expiresAt = Date.now() + JOB_TTL_MS;
    void processJob(job)
      .catch((error) => failJobSafely(job, error))
      .finally(() => {
        releaseActiveJob(job.jobId);
        scheduleJobs();
      });
  }
}

async function processJob(job) {
  job.workspace = await createWorkspace(job.jobId);
  const sourcePath = createTempFilePath(job.workspace, ".source");

  setStage(job, "downloading", null);
  await fetchDirectMedia(job.sourceUrl, sourcePath, (receivedBytes, totalBytes) => {
    job.progress =
      Number.isFinite(totalBytes) && totalBytes > 0
        ? Math.min(99, Math.floor((receivedBytes / totalBytes) * 100))
        : null;
  });
  job.sourceUrl = null;

  setStage(job, "probing", null);
  const probedMedia = await probeMedia(sourcePath);
  const { filenameMetadata, ...media } = probedMedia;
  job.media = media;
  job.filenameMetadata = filenameMetadata;

  if (job.requestedOutputs.includes("mp3") && !job.media.audio) {
    throw new MediaError("MISSING_AUDIO", "The source does not contain an audio stream.");
  }

  let mp3Path = null;
  if (job.requestedOutputs.includes("mp3")) {
    mp3Path = createTempFilePath(job.workspace, ".mp3");
    job.outputs.mp3.status = "processing";
    setStage(job, "converting", null);
    await convertToMp3(sourcePath, mp3Path, job.media.duration, (percent) => {
      job.progress = percent;
    });
    const mp3Stats = await fs.stat(mp3Path);
    if (mp3Stats.size === 0) {
      throw new MediaError("PROCESSING_FAILED", "The MP3 output could not be created.");
    }
  }

  if (job.requestedOutputs.includes("original")) {
    job.outputFiles.original = sourcePath;
    job.outputs.original.status = "ready";
  }
  if (mp3Path) {
    job.outputFiles.mp3 = mp3Path;
    job.outputs.mp3.status = "ready";
  }

  setStage(job, "completed", 100);
  job.error = null;
  job.expiresAt = Date.now() + JOB_TTL_MS;
}

function expireJobs() {
  if (cleanupPromise) {
    return cleanupPromise;
  }

  cleanupPromise = (async () => {
    try {
      const now = Date.now();
      for (const [jobId, job] of jobs) {
        if (job.expiresAt > now || activeJobIds.has(jobId) || job.downloadCount > 0) {
          continue;
        }
        jobs.delete(jobId);
        const queueIndex = queue.indexOf(job);
        if (queueIndex >= 0) {
          queue.splice(queueIndex, 1);
        }
        await cleanupWorkspace(job.workspace);
      }

      const activeWorkspaceIds = new Set(
        Array.from(jobs.values())
          .filter((job) => job.workspace)
          .map((job) => job.workspace.id)
      );
      await cleanupExpiredWorkspaces(activeWorkspaceIds, now - JOB_TTL_MS);
    } finally {
      cleanupPromise = null;
    }
  })();
  return cleanupPromise;
}

const cleanupTimer = setInterval(() => {
  void expireJobs().catch(() => {
    console.error("Media job expiration cleanup failed.");
  });
}, 60 * 1000);
cleanupTimer.unref();
void expireJobs().catch(() => {
  console.error("Media job expiration cleanup failed.");
});

async function createMediaJob(url, requestedOutputs) {
  await expireJobs();
  if (jobs.size >= MAX_RETAINED_JOBS) {
    throw new MediaError("QUEUE_FULL", "Media job capacity is full. Try again later.");
  }

  const jobId = crypto.randomBytes(32).toString("hex");
  const outputs = Object.fromEntries(
    requestedOutputs.map((format) => [format, { status: "pending" }])
  );
  const job = {
    jobId,
    sourceUrl: url,
    requestedOutputs: [...requestedOutputs],
    outputs,
    outputFiles: {},
    media: null,
    filenameMetadata: null,
    status: "queued",
    stage: "queued",
    progress: null,
    error: null,
    workspace: null,
    downloadCount: 0,
    createdAt: Date.now(),
    expiresAt: Date.now() + JOB_TTL_MS,
  };

  jobs.set(jobId, job);
  queue.push(job);
  scheduleJobs();
  return jobId;
}

function getMediaJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) {
    return null;
  }
  if (job.expiresAt <= Date.now() && !activeJobIds.has(jobId)) {
    void expireJobs().catch(() => {
      console.error("Media job expiration cleanup failed.");
    });
    return null;
  }

  const outputs = {};
  for (const [format, output] of Object.entries(job.outputs)) {
    outputs[format] = { status: output.status };
    if (output.status === "ready") {
      outputs[format].downloadUrl =
        `/api/media/jobs/${job.jobId}/download?format=${encodeURIComponent(format)}`;
    }
  }

  return {
    jobId: job.jobId,
    status: job.status,
    stage: job.stage,
    progress: job.progress,
    media: job.media,
    outputs,
    error: job.error,
  };
}

function getMediaOutput(jobId, format) {
  const job = jobs.get(jobId);
  if (!job) {
    return { kind: "not_found" };
  }
  if (job.expiresAt <= Date.now() && !activeJobIds.has(jobId)) {
    void expireJobs().catch(() => {
      console.error("Media job expiration cleanup failed.");
    });
    return { kind: "not_found" };
  }
  const output = job.outputs[format];
  if (!output) {
    return { kind: "invalid_format" };
  }
  if (output.status !== "ready" || !job.outputFiles[format]) {
    return { kind: "not_ready" };
  }
  job.downloadCount += 1;
  let released = false;
  return {
    kind: "ready",
    filePath: job.outputFiles[format],
    filenameMetadata: job.filenameMetadata,
    release: () => {
      if (released) {
        return;
      }
      released = true;
      job.downloadCount = Math.max(0, job.downloadCount - 1);
      if (job.expiresAt <= Date.now()) {
        void expireJobs().catch(() => {
          console.error("Media job expiration cleanup failed.");
        });
      }
    },
  };
}

module.exports = {
  createMediaJob,
  expireJobs,
  getMediaJob,
  getMediaOutput,
};
