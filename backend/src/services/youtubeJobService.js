const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { convertToMp3, convertToMp4 } = require("./mediaConvertService");
const { probeMedia } = require("./mediaProbeService");
const {
  createAnalysis,
  expireAnalyses,
  getAnalysis,
  getAnalysisMediaUrl,
  isValidYtDlpFormatSelector,
  resolveFormatSelection,
} = require("./youtubeAnalysisService");
const { validateMediaUrl } = require("../utils/platformUrl");
const { downloadMediaFormat, extractMediaInfo } = require("./ytDlpService");
const { MediaError } = require("../utils/mediaErrors");
const {
  cleanupExpiredWorkspaces,
  cleanupWorkspace,
  cleanupWorkspaceExcept,
  createTempFilePath,
  createWorkspace,
  getOrphanedWorkspaceSize,
  getWorkspaceSize,
} = require("../utils/safeTempFiles");

const JOB_TTL_MS = 60 * 60 * 1000;
const MAX_DURATION_SECONDS = 2 * 60 * 60;
const ALLOWED_MEDIA_EXTENSIONS = new Set([
  ".mp4",
  ".m4a",
  ".webm",
  ".mkv",
  ".mov",
  ".3gp",
  ".mp3",
  ".opus",
]);

function hasContainer(probed, expected) {
  return (
    typeof (probed && probed.container) === "string" &&
    probed.container.split(",").some((container) => container.trim().toLowerCase() === expected)
  );
}

function isMp4Container(probed) {
  const majorBrand = probed && probed.filenameMetadata && probed.filenameMetadata.majorBrand;
  return (
    hasContainer(probed, "mp4") &&
    typeof majorBrand === "string" &&
    /^(?:isom|iso[2-9][0-9]?|mp4[12]|mp4v|avc1|m4v|msnv|dash|f4v)$/i.test(majorBrand.trim())
  );
}

function isValidVideoOutput(probed, expectedHeight, sourceHeight, platform) {
  const heightMatches =
    probed &&
    probed.video &&
    (probed.video.height === expectedHeight ||
      (platform !== "YouTube" &&
        Number.isInteger(sourceHeight) &&
        sourceHeight > 0 &&
        sourceHeight <= 8640 &&
        probed.video.height === sourceHeight));
  return (
    isMp4Container(probed) &&
    probed.video &&
    probed.video.codec === "h264" &&
    heightMatches &&
    probed.audio &&
    probed.audio.codec === "aac"
  );
}

function diagnosticContainerNames(value) {
  if (typeof value !== "string") {
    return null;
  }
  const names = value
    .split(",")
    .map((name) => name.trim())
    .filter((name) => /^[A-Za-z0-9._+-]{1,32}$/.test(name))
    .slice(0, 16);
  return names.length > 0 ? names : null;
}

function logVideoOutputValidationFailure(sourceProbe, outputProbe, expectedHeight) {
  console.error("Media video output validation failed:", {
    sourceContainerNames: diagnosticContainerNames(sourceProbe && sourceProbe.container),
    outputContainerNames: diagnosticContainerNames(outputProbe && outputProbe.container),
    videoCodec: outputProbe && outputProbe.video ? outputProbe.video.codec : null,
    audioCodec: outputProbe && outputProbe.audio ? outputProbe.audio.codec : null,
    probedHeight: outputProbe && outputProbe.video ? outputProbe.video.height : null,
    expectedHeight: Number.isInteger(expectedHeight) ? expectedHeight : null,
  });
}

function isValidMp3Output(probed) {
  return hasContainer(probed, "mp3") && probed.audio && probed.audio.codec === "mp3";
}

function mediaError(code, message) {
  return new MediaError(code, message);
}

function safeFailure(error) {
  if (error instanceof MediaError) {
    return { code: error.code, message: error.message };
  }
  if (error && error.code === "ENOSPC") {
    return {
      code: "WORKSPACE_LIMIT",
      message: "There is not enough temporary storage available.",
    };
  }
  return {
    code: "PROCESSING_FAILED",
    message: "The media job could not be completed.",
  };
}

function safeDiagnosticSyscall(value) {
  if (typeof value !== "string") {
    return null;
  }
  const [operation, target] = value.trim().split(/\s+/, 2);
  if (!operation || !/^[a-zA-Z_]{1,32}$/.test(operation)) {
    return null;
  }
  if (operation.toLowerCase() === "spawn" && target && /^[a-zA-Z0-9._+-]{1,64}$/.test(target)) {
    return `${operation} ${target}`;
  }
  return operation;
}

function safeProcessingDetails(error, stage, operation = null) {
  const errorName =
    error && typeof error.name === "string" && /^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(error.name)
      ? error.name
      : null;
  const errorCode =
    error && typeof error.code === "string" && /^[A-Z0-9_]{1,32}$/.test(error.code)
      ? error.code
      : null;
  const errno = error && Number.isInteger(error.errno) ? error.errno : null;
  const syscall = safeDiagnosticSyscall(error && error.syscall);
  const details = {
    stage: typeof stage === "string" && /^[a-z_]{1,32}$/.test(stage) ? stage : null,
    errorName,
    errorCode,
    errno,
    syscall,
  };
  if (["getWorkspaceSize", "readdir", "lstat"].includes(operation)) {
    details.operation = operation;
  }

  const diagnostics = error && error.diagnostics;
  if (!diagnostics || typeof diagnostics !== "object") {
    return details;
  }
  if (["spawn", "stream", "exit", "timeout", "output_limit"].includes(diagnostics.kind)) {
    details.diagnosticKind = diagnostics.kind;
  }
  if (typeof diagnostics.errorCode === "string" && /^[A-Z0-9_]{1,64}$/.test(diagnostics.errorCode)) {
    details.diagnosticCode = diagnostics.errorCode;
  }
  const diagnosticSyscall = safeDiagnosticSyscall(diagnostics.syscall);
  if (diagnosticSyscall) {
    details.diagnosticSyscall = diagnosticSyscall;
  }
  if (Object.prototype.hasOwnProperty.call(diagnostics, "exitCode")) {
    if (Number.isInteger(diagnostics.exitCode) || diagnostics.exitCode === null) {
      details.exitCode = diagnostics.exitCode;
    }
  }
  if (Object.prototype.hasOwnProperty.call(diagnostics, "signal")) {
    if (
      diagnostics.signal === null ||
      (typeof diagnostics.signal === "string" && /^SIG[A-Z0-9]+$/.test(diagnostics.signal))
    ) {
      details.signal = diagnostics.signal;
    }
  }
  return details;
}

function isWithin(directory, candidate) {
  const relative = path.relative(directory, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function findDownloadCandidates(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.startsWith("download-"))
    .map((entry) => path.join(directory, entry.name));
}

async function getWorkspaceFileCategories(directory, printedPath = null) {
  const categories = {
    downloadFilesWithAllowedExtension: 0,
    downloadFilesWithOtherExtension: 0,
    otherRegularFiles: 0,
    directories: 0,
    symlinks: 0,
    otherEntries: 0,
  };
  const workspaceFileCountsByAllowedExtension = {};
  for (const extension of ALLOWED_MEDIA_EXTENSIONS) {
    workspaceFileCountsByAllowedExtension[extension] = 0;
  }
  let printedBasenameMatchesWorkspaceEntry = null;
  let printedExtensionMatchesWorkspaceFile = null;
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    const errorCode =
      error && typeof error.code === "string" && /^[A-Z0-9_]{1,32}$/.test(error.code)
        ? error.code
        : "UNKNOWN";
    return {
      categories: null,
      workspaceFileCountsByAllowedExtension: null,
      printedBasenameMatchesWorkspaceEntry: null,
      printedExtensionMatchesWorkspaceFile: null,
      errorCode,
    };
  }

  if (printedPath) {
    printedBasenameMatchesWorkspaceEntry = false;
    printedExtensionMatchesWorkspaceFile = false;
  }
  const printedBasename = printedPath ? path.basename(printedPath) : null;
  const printedExtension = printedPath ? path.extname(printedPath).toLowerCase() : null;
  const normalizeBasename = (value) =>
    process.platform === "win32" ? value.toLowerCase() : value;

  for (const entry of entries) {
    if (
      printedPath &&
      normalizeBasename(entry.name) === normalizeBasename(printedBasename)
    ) {
      printedBasenameMatchesWorkspaceEntry = true;
    }
    if (entry.isSymbolicLink()) {
      categories.symlinks += 1;
    } else if (entry.isFile()) {
      const extension = path.extname(entry.name).toLowerCase();
      if (Object.prototype.hasOwnProperty.call(workspaceFileCountsByAllowedExtension, extension)) {
        workspaceFileCountsByAllowedExtension[extension] += 1;
      }
      if (printedPath && extension === printedExtension) {
        printedExtensionMatchesWorkspaceFile = true;
      }
      if (entry.name.startsWith("download-")) {
        if (ALLOWED_MEDIA_EXTENSIONS.has(extension)) {
          categories.downloadFilesWithAllowedExtension += 1;
        } else {
          categories.downloadFilesWithOtherExtension += 1;
        }
      } else {
        categories.otherRegularFiles += 1;
      }
    } else if (entry.isDirectory()) {
      categories.directories += 1;
    } else {
      categories.otherEntries += 1;
    }
  }
  return {
    categories,
    workspaceFileCountsByAllowedExtension,
    printedBasenameMatchesWorkspaceEntry,
    printedExtensionMatchesWorkspaceFile,
    errorCode: null,
  };
}

async function findDownloadOutput(workspace, printedPath, platform = "YouTube") {
  const directory = path.resolve(workspace.directory);
  const hasPrintedPath =
    typeof printedPath === "string" && Boolean(printedPath.trim());
  const fallbackScanUsed = !hasPrintedPath;
  const candidates = hasPrintedPath
    ? [path.resolve(printedPath.trim())]
    : await findDownloadCandidates(directory);
  let printedPathDiagnostics = null;
  let candidatesExamined = 0;
  let rejectedCandidates = 0;
  const rejectionReasons = {
    missing: 0,
    empty: 0,
    disallowed_extension: 0,
    not_regular_file: 0,
    symlink: 0,
  };

  function rejectCandidate(reason) {
    rejectedCandidates += 1;
    rejectionReasons[reason] += 1;
  }

  async function validateCandidates(paths) {
    const valid = [];
    for (const candidate of paths) {
      if (!isWithin(directory, candidate) || path.dirname(candidate) !== directory) {
        continue;
      }
      candidatesExamined += 1;
      let stats;
      try {
        stats = await fs.lstat(candidate);
      } catch (error) {
        if (!error || error.code !== "ENOENT") {
          throw error;
        }
        const workspaceStats = await fs.lstat(directory);
        if (!workspaceStats.isDirectory() || workspaceStats.isSymbolicLink()) {
          throw error;
        }
        if (hasPrintedPath) {
          const fileCategories = await getWorkspaceFileCategories(directory, candidate);
          printedPathDiagnostics = {
            isAbsolute: path.isAbsolute(printedPath.trim()),
            resolvesInsideWorkspace:
              isWithin(directory, candidate) && path.dirname(candidate) === directory,
            workspaceExists: fileCategories.errorCode !== "ENOENT",
            workspaceFileCategories: fileCategories.categories,
            workspaceFileCountsByAllowedExtension:
              fileCategories.workspaceFileCountsByAllowedExtension,
            printedBasenameMatchesWorkspaceEntry:
              fileCategories.printedBasenameMatchesWorkspaceEntry,
            printedExtensionMatchesWorkspaceFile:
              fileCategories.printedExtensionMatchesWorkspaceFile,
            workspaceFileCategoryScanErrorCode: fileCategories.errorCode,
          };
        }
        rejectCandidate("missing");
        continue;
      }
      if (stats.isSymbolicLink()) {
        rejectCandidate("symlink");
        continue;
      }
      if (!stats.isFile()) {
        rejectCandidate("not_regular_file");
        continue;
      }
      if (stats.size === 0) {
        rejectCandidate("empty");
        continue;
      }
      if (!ALLOWED_MEDIA_EXTENSIONS.has(path.extname(candidate).toLowerCase())) {
        rejectCandidate("disallowed_extension");
        continue;
      }
      valid.push({ path: candidate, size: stats.size });
    }
    return valid;
  }

  const valid = await validateCandidates(candidates);
  const discoveryDetails = {
    printedPathProvided: hasPrintedPath,
    candidatesExamined,
    validCandidates: valid.length,
    rejectedCandidates,
    rejectionReasons,
    fallbackScanUsed,
  };
  if (printedPathDiagnostics) {
    discoveryDetails.printedPathDiagnostics = printedPathDiagnostics;
  }
  console.info(`${platform} media output discovery:`, discoveryDetails);
  if (valid.length !== 1) {
    throw mediaError("INVALID_MEDIA", "The downloaded output could not be validated.");
  }
  return valid[0];
}

function createMediaJobService(options = {}) {
  const config = options.config;
  const extractInfo = options.extractInfo || extractMediaInfo;
  const downloadFormat = options.downloadFormat || downloadMediaFormat;
  const probe = options.probeMedia || probeMedia;
  const mp3Converter = options.convertToMp3 || convertToMp3;
  const mp4Converter = options.convertToMp4 || convertToMp4;
  const tempRoot = options.tempRoot;
  const workspaceFactory =
    options.createWorkspace ||
    ((jobId) => createWorkspace(jobId, tempRoot ? { tempRoot } : undefined));
  const workspaceSize = options.getWorkspaceSize || getWorkspaceSize;
  const orphanedWorkspaceSize =
    options.getOrphanedWorkspaceSize ||
    ((activeIds) =>
      getOrphanedWorkspaceSize(activeIds, tempRoot ? { tempRoot } : undefined));
  const expiredWorkspacesCleanup =
    options.cleanupExpiredWorkspaces ||
    ((activeWorkspaceIds, cutoffTime) =>
      cleanupExpiredWorkspaces(
        activeWorkspaceIds,
        cutoffTime,
        tempRoot ? { tempRoot } : undefined
      ));
  const jobs = new Map();
  const queue = [];
  const activeJobIds = new Set();
  const activeRuns = new Map();
  let activeJobs = 0;
  let creatingJobs = 0;
  let createQueue = Promise.resolve();
  let cleanupPromise = null;
  const cleanupTimer = setInterval(() => {
    void expireJobs().catch(() => {
      console.error("Media job expiration cleanup failed.");
    });
  }, 60 * 1000);
  cleanupTimer.unref();

  function publicJob(job) {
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
      statusUrl: `/api/media/jobs/${job.jobId}`,
      status: job.status,
      stage: job.stage,
      progress: job.progress,
      outputs,
      error: job.error,
    };
  }

  function setStage(job, stage, progress = null) {
    job.stage = stage;
    job.progress = progress;
  }

  async function analyze(inputUrl, signal) {
    const validated = validateMediaUrl(inputUrl);
    const info = await extractInfo(validated.url, { config, signal });
    return createAnalysis(info, validated.mediaId, validated.platform, validated.url);
  }

  async function expireJobs(now = Date.now()) {
    if (cleanupPromise) {
      return cleanupPromise;
    }
    cleanupPromise = (async () => {
      try {
        for (const [jobId, job] of jobs) {
          if (job.expiresAt > now || activeJobIds.has(jobId) || job.downloadCount > 0) {
            continue;
          }
          jobs.delete(jobId);
          const index = queue.indexOf(job);
          if (index >= 0) {
            queue.splice(index, 1);
          }
          await cleanupWorkspace(job.workspace);
        }
        const activeWorkspaceIds = new Set(
          [...jobs.values()].filter((job) => job.workspace).map((job) => job.workspace.id)
        );
        await expiredWorkspacesCleanup(activeWorkspaceIds, now - JOB_TTL_MS);
      } finally {
        cleanupPromise = null;
      }
    })();
    return cleanupPromise;
  }

  async function processJob(job) {
    const videoUrl = getAnalysisMediaUrl(job.analysisId);
    job.workspace = await workspaceFactory(job.jobId);
    const abortController = new AbortController();
    job.abortController = abortController;
    if (job.cancelRequested) {
      abortController.abort();
    }
    let monitorError = null;
    let monitorRunning = false;
    const maxDownloadBytes = Math.min(config.maxDownloadBytes, config.maxOutputBytes);
    const monitor = setInterval(async () => {
      if (monitorRunning || abortController.signal.aborted) {
        return;
      }
      monitorRunning = true;
      let monitorOperation = "getWorkspaceSize";
      try {
        const size = await getWorkspaceSize(job.workspace);
        monitorOperation = "readdir";
        const files = await fs.readdir(job.workspace.directory, { withFileTypes: true });
        let oversizedOutput = false;
        for (const entry of files) {
          if (!entry.isFile() || !entry.name.startsWith("download-")) {
            continue;
          }
          monitorOperation = "lstat";
          const filePath = path.join(job.workspace.directory, entry.name);
          let stats;
          try {
            stats = await fs.lstat(filePath);
          } catch (error) {
            if (!error || error.code !== "ENOENT") {
              throw error;
            }
            const workspaceStats = await fs.lstat(job.workspace.directory);
            if (!workspaceStats.isDirectory() || workspaceStats.isSymbolicLink()) {
              throw error;
            }
            continue;
          }
          if (stats.isSymbolicLink() || stats.size > maxDownloadBytes) {
            oversizedOutput = true;
            break;
          }
        }
        if (oversizedOutput) {
          monitorError = mediaError("OUTPUT_TOO_LARGE", "The media output exceeds the configured size limit.");
          abortController.abort();
        } else if (size > config.maxWorkspaceBytes) {
          monitorError = mediaError("WORKSPACE_LIMIT", "The media workspace limit was exceeded.");
          abortController.abort();
        }
      } catch (error) {
        console.error(
          `${job.platform} media workspace check failed:`,
          safeProcessingDetails(error, job.stage, monitorOperation)
        );
        monitorError = mediaError("PROCESSING_FAILED", "The media workspace could not be checked.");
        abortController.abort();
      } finally {
        monitorRunning = false;
      }
    }, 100);
    monitor.unref();
    const timeout = setTimeout(() => {
      job.timedOut = true;
      abortController.abort();
    }, config.jobTimeoutMs);
    timeout.unref();

    try {
      setStage(job, "downloading");
      const { printedPath } = await downloadFormat(
        videoUrl,
        job.selector,
        job.workspace,
        {
          config,
          signal: abortController.signal,
          timeoutMs: config.jobTimeoutMs,
          onProgress: (progress) => {
            job.progress = progress;
          },
        }
      );
      if (monitorError) {
        throw monitorError;
      }
      const downloaded = await findDownloadOutput(
        job.workspace,
        printedPath || null,
        job.platform
      );
      if (downloaded.size > maxDownloadBytes) {
        throw mediaError("OUTPUT_TOO_LARGE", "The media output exceeds the configured size limit.");
      }

      setStage(job, "validating");
      const sourceProbe = await probe(downloaded.path, {
        ffprobePath: config.ffprobePath,
        timeoutMs: config.processTimeoutMs,
        signal: abortController.signal,
        probePhase: "source",
      });
      if (monitorError) {
        throw monitorError;
      }
      if (
        (job.mode === "video" && (!sourceProbe.video || !sourceProbe.audio)) ||
        (job.mode === "audio" && !sourceProbe.audio)
      ) {
        throw mediaError("INVALID_MEDIA", "The downloaded output is missing a required media stream.");
      }

      let outputPath = downloaded.path;
      let outputFormat = job.outputFormat;
      const conversionDuration = Number.isFinite(job.duration)
        ? job.duration
        : sourceProbe.duration;
      if (job.mode === "video") {
        const alreadyCompatible =
          sourceProbe.video &&
          sourceProbe.video.codec === "h264" &&
          sourceProbe.audio &&
          sourceProbe.audio.codec === "aac" &&
          isMp4Container(sourceProbe) &&
          path.extname(downloaded.path).toLowerCase() === ".mp4";
        if (!alreadyCompatible) {
          outputPath = createTempFilePath(job.workspace, ".mp4");
          setStage(job, "converting");
          await mp4Converter(
            downloaded.path,
            outputPath,
            conversionDuration,
            sourceProbe,
            (progress) => {
              job.progress = progress;
            },
            {
              ffmpegPath: config.ffmpegPath,
              maxOutputBytes: config.maxOutputBytes,
              timeoutMs: config.processTimeoutMs,
              signal: abortController.signal,
            }
          );
        }
      } else {
        const alreadyMp3 =
          sourceProbe.audio &&
          sourceProbe.audio.codec === "mp3" &&
          hasContainer(sourceProbe, "mp3") &&
          path.extname(downloaded.path).toLowerCase() === ".mp3";
        if (!alreadyMp3) {
          outputPath = createTempFilePath(job.workspace, ".mp3");
          setStage(job, "converting");
          await mp3Converter(
            downloaded.path,
            outputPath,
            conversionDuration,
            (progress) => {
              job.progress = progress;
            },
            {
              ffmpegPath: config.ffmpegPath,
              maxOutputBytes: config.maxOutputBytes,
              timeoutMs: config.processTimeoutMs,
              signal: abortController.signal,
              copyAudio: sourceProbe.audio && sourceProbe.audio.codec === "mp3",
            }
          );
        }
      }
      if (monitorError) {
        throw monitorError;
      }
      const stats = await fs.stat(outputPath);
      if (stats.size <= 0 || stats.size > config.maxOutputBytes) {
        throw mediaError("OUTPUT_TOO_LARGE", "The media output exceeds the configured size limit.");
      }

      setStage(job, "validating");
      const probed = await probe(outputPath, {
        ffprobePath: config.ffprobePath,
        timeoutMs: config.processTimeoutMs,
        signal: abortController.signal,
        probePhase: job.mode === "audio" ? "final_mp3" : "final_video",
      });
      const validVideoOutput =
        job.mode !== "video" ||
        isValidVideoOutput(
          probed,
          job.expectedHeight,
          sourceProbe.video && sourceProbe.video.height,
          job.platform
        );
      if (job.mode === "video" && !validVideoOutput) {
        logVideoOutputValidationFailure(sourceProbe, probed, job.expectedHeight);
      }
      if (
        probed.duration > MAX_DURATION_SECONDS ||
        !validVideoOutput ||
        (job.mode === "audio" && !isValidMp3Output(probed))
      ) {
        throw mediaError("INVALID_MEDIA", "The downloaded output is not a supported media file.");
      }
      await cleanupWorkspaceExcept(job.workspace, outputPath);
      job.outputFiles[outputFormat] = {
        path: outputPath,
        size: stats.size,
        extension: path.extname(outputPath).toLowerCase(),
      };
      job.outputs[outputFormat].status = "ready";
      job.status = "completed";
      setStage(job, "completed", 100);
      job.expiresAt = Date.now() + JOB_TTL_MS;
    } catch (error) {
      const processingError = monitorError || error;
      if (!job.cancelRequested && !job.timedOut) {
        console.error(
          `${job.platform} media job processing failed:`,
          safeProcessingDetails(processingError, job.stage)
        );
      }
      const failure = job.cancelRequested
        ? { code: "CANCELLED", message: "The media job was cancelled." }
        : job.timedOut
          ? { code: "PROCESSING_TIMEOUT", message: "The media job exceeded its time limit." }
          : safeFailure(processingError);
      job.outputFiles = {};
      try {
        await cleanupWorkspace(job.workspace);
      } catch {
        console.error(`${job.platform} media workspace cleanup failed.`);
      }
      job.workspace = null;
      job.error = failure;
      job.status = job.cancelRequested ? "cancelled" : "failed";
      setStage(job, job.status, null);
      job.expiresAt = Date.now() + JOB_TTL_MS;
      for (const output of Object.values(job.outputs)) {
        output.status = job.status;
      }
      if (failure.code !== "CANCELLED") {
        console.error(`${job.platform} media job failed (${failure.code}).`);
      }
    } finally {
      clearInterval(monitor);
      clearTimeout(timeout);
      job.abortController = null;
    }
  }

  function scheduleJobs() {
    while (activeJobs < config.maxConcurrentJobs && queue.length > 0) {
      const job = queue.shift();
      if (!jobs.has(job.jobId) || job.status !== "queued") {
        continue;
      }
      activeJobs += 1;
      activeJobIds.add(job.jobId);
      job.status = "processing";
      job.expiresAt = Date.now() + JOB_TTL_MS;
      const run = processJob(job)
        .catch(async (error) => {
          console.error(
            `${job.platform} media job processing failed:`,
            safeProcessingDetails(error, job.stage)
          );
          try {
            await cleanupWorkspace(job.workspace);
          } catch {
            console.error(`${job.platform} media workspace cleanup failed.`);
          }
          job.workspace = null;
          job.error = { code: "PROCESSING_FAILED", message: "The media job could not be completed." };
          job.status = "failed";
          setStage(job, "failed");
        })
        .finally(() => {
          activeJobIds.delete(job.jobId);
          activeRuns.delete(job.jobId);
          activeJobs -= 1;
          scheduleJobs();
        });
      activeRuns.set(job.jobId, run);
    }
  }

  function runCreateSerialized(task) {
    const run = createQueue.then(task, task);
    createQueue = run.catch(() => {});
    return run;
  }

  async function getJobWorkspaceReservationBytes(job) {
    if (job.status === "completed") {
      if (!job.workspace) {
        return 0;
      }
      try {
        return await workspaceSize(job.workspace);
      } catch (error) {
        if (error && error.code === "ENOENT" && !jobs.has(job.jobId)) {
          return 0;
        }
        throw error;
      }
    }
    if ((job.status === "failed" || job.status === "cancelled") && !job.workspace) {
      return 0;
    }
    return config.maxWorkspaceBytes;
  }

  async function calculateAggregateWorkspaceBytes() {
    const activeWorkspaceIds = new Set(
      [...jobs.values()].filter((job) => job.workspace).map((job) => job.workspace.id)
    );
    const orphanedBytes = await orphanedWorkspaceSize(activeWorkspaceIds);
    let totalBytes = orphanedBytes + config.maxWorkspaceBytes * creatingJobs;
    for (const job of jobs.values()) {
      totalBytes += await getJobWorkspaceReservationBytes(job);
    }
    return totalBytes;
  }

  async function createJob(analysisId, mode, formatKey) {
    return runCreateSerialized(async () => {
      await expireJobs();
      if (jobs.size + creatingJobs >= config.maxRetainedJobs) {
        throw mediaError("QUEUE_FULL", "Media job capacity is full. Try again later.");
      }
      creatingJobs += 1;
      try {
        const aggregateBytes = await calculateAggregateWorkspaceBytes();
        if (aggregateBytes > config.maxAggregateWorkspaceBytes) {
          throw mediaError("WORKSPACE_LIMIT", "The aggregate media workspace limit was exceeded.");
        }

        const selection = resolveFormatSelection(analysisId, mode, formatKey);
        const analysis = getAnalysis(analysisId);
        let selector;
        let outputFormat;
        let expectedHeight = null;
        if (mode === "video") {
          selector = selection.format.selector;
          outputFormat = "video";
          expectedHeight = selection.format.height;
        } else {
          selector = selection.format.sourceFormatIds.join("/");
          outputFormat = "mp3";
        }
        if (
          !isValidYtDlpFormatSelector(selector) ||
          (analysis.duration !== null &&
            (!Number.isFinite(analysis.duration) ||
              analysis.duration > MAX_DURATION_SECONDS)) ||
          (mode === "video" && (!Number.isInteger(expectedHeight) || expectedHeight <= 0))
        ) {
          throw mediaError("INVALID_FORMAT", "The selected format is not available.");
        }

        const jobId = crypto.randomBytes(32).toString("hex");
        const job = {
          jobId,
          analysisId,
          platform: analysis.platform,
          title: analysis.title,
          mode,
          selector,
          outputFormat,
          expectedHeight,
          duration: analysis.duration,
          status: "queued",
          stage: "queued",
          progress: null,
          error: null,
          outputs: { [outputFormat]: { status: "pending" } },
          outputFiles: {},
          workspace: null,
          abortController: null,
          cancelRequested: false,
          timedOut: false,
          downloadCount: 0,
          expiresAt: Date.now() + JOB_TTL_MS,
        };
        jobs.set(jobId, job);
        queue.push(job);
        scheduleJobs();
        return publicJob(job);
      } finally {
        creatingJobs -= 1;
      }
    });
  }

  async function cancelJob(jobId) {
    await expireJobs();
    const job = jobs.get(jobId);
    if (!job) {
      return null;
    }
    if (job.status === "queued") {
      const index = queue.indexOf(job);
      if (index >= 0) {
        queue.splice(index, 1);
      }
      job.status = "cancelled";
      job.error = { code: "CANCELLED", message: "The media job was cancelled." };
      setStage(job, "cancelled");
      for (const output of Object.values(job.outputs)) {
        output.status = "cancelled";
      }
      job.expiresAt = Date.now() + JOB_TTL_MS;
      return publicJob(job);
    }
    if (job.status === "processing") {
      job.cancelRequested = true;
      job.status = "cancelling";
      setStage(job, "cancelling");
      job.abortController?.abort();
    }
    return publicJob(job);
  }

  async function getJob(jobId) {
    await expireJobs();
    const job = jobs.get(jobId);
    return job ? publicJob(job) : null;
  }

  async function shutdown() {
    clearInterval(cleanupTimer);
    for (const job of queue.splice(0)) {
      job.status = "cancelled";
      job.cancelRequested = true;
      job.error = { code: "CANCELLED", message: "The media job was cancelled." };
      setStage(job, "cancelled");
      for (const output of Object.values(job.outputs)) {
        output.status = "cancelled";
      }
    }
    for (const jobId of activeJobIds) {
      const job = jobs.get(jobId);
      if (job) {
        job.cancelRequested = true;
        job.abortController?.abort();
      }
    }
    await Promise.allSettled(activeRuns.values());
  }

  async function acquireOutput(jobId, format) {
    await expireJobs();
    const job = jobs.get(jobId);
    if (!job) {
      return { kind: "not_found" };
    }
    const output = job.outputs[format];
    const file = job.outputFiles[format];
    if (!output || output.status !== "ready" || !file) {
      return { kind: "not_ready" };
    }
    const stats = await fs.stat(file.path);
    if (!stats.isFile() || stats.size !== file.size || stats.size > config.maxOutputBytes) {
      return { kind: "not_ready" };
    }
    job.downloadCount += 1;
    let released = false;
    return {
      kind: "ready",
      filePath: file.path,
      extension: file.extension,
      title: job.title,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        job.downloadCount = Math.max(0, job.downloadCount - 1);
        if (job.expiresAt <= Date.now()) {
          void expireJobs();
        }
      },
    };
  }

  return {
    analyze,
    acquireOutput,
    cancelJob,
    createJob,
    expireJobs,
    getJob,
    shutdown,
  };
}

const createYouTubeJobService = createMediaJobService;

module.exports = { createMediaJobService, createYouTubeJobService };
