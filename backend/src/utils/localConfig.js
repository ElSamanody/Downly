const net = require("node:net");
const path = require("node:path");

function parsePositiveInteger(value, name, fallback) {
  if (value === undefined || value === "") {
    return fallback;
  }
  if (!/^[1-9][0-9]*$/.test(value)) {
    throw new Error(`${name} must be a positive integer.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${name} is outside the supported range.`);
  }
  return parsed;
}

function parsePort(value, name, fallback) {
  const port = parsePositiveInteger(value, name, fallback);
  if (port > 65535) {
    throw new Error(`${name} must be a valid TCP port.`);
  }
  return port;
}

function resolveConfiguredExecutable(value, defaultName, name) {
  const executable = value || defaultName;
  if (
    typeof executable !== "string" ||
    executable.length === 0 ||
    executable.includes("\0") ||
    (!path.isAbsolute(executable) && !/^[a-zA-Z0-9._-]+(?:\.exe)?$/i.test(executable))
  ) {
    throw new Error(`${name} must be an absolute path or a fixed executable name.`);
  }
  return executable;
}

function resolveConfiguredLocation(value, name) {
  if (value === undefined || value === "") {
    return null;
  }
  if (
    typeof value !== "string" ||
    value.includes("\0") ||
    !path.isAbsolute(value)
  ) {
    throw new Error(`${name} must be an absolute path.`);
  }
  return value;
}

function requireWorkerToken(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error("WORKER_AUTH_TOKEN must be 32 random bytes encoded as 64 hex characters.");
  }
  return value.toLowerCase();
}

function resolveApiHost(env = process.env) {
  const host = env.API_HOST || "127.0.0.1";
  const loopback =
    host === "localhost" ||
    host === "::1" ||
    (net.isIP(host) === 4 && host.startsWith("127."));
  if (loopback) {
    return host;
  }
  if (
    env.ALLOW_NON_LOOPBACK !== "true" ||
    env.PRODUCTION_WORKER_ISOLATED !== "true" ||
    env.OUTBOUND_NETWORK_POLICY_DECLARED !== "true"
  ) {
    throw new Error(
      "Non-loopback API binding requires explicit worker isolation and outbound network policy declarations."
    );
  }
  return host;
}

function loadWorkerConfig(env = process.env) {
  const maxOutputBytes = parsePositiveInteger(
    env.MAX_OUTPUT_BYTES,
    "MAX_OUTPUT_BYTES",
    512 * 1024 * 1024
  );
  const maxDownloadBytes = parsePositiveInteger(
    env.MAX_DOWNLOAD_BYTES,
    "MAX_DOWNLOAD_BYTES",
    512 * 1024 * 1024
  );
  const maxWorkspaceBytes = parsePositiveInteger(
    env.MAX_WORKSPACE_BYTES,
    "MAX_WORKSPACE_BYTES",
    2 * 1024 * 1024 * 1024
  );
  const maxRetainedJobs = parsePositiveInteger(
    env.MAX_RETAINED_JOBS,
    "MAX_RETAINED_JOBS",
    4
  );
  const maxConcurrentJobs = parsePositiveInteger(
    env.MAX_CONCURRENT_JOBS,
    "MAX_CONCURRENT_JOBS",
    2
  );
  const maxAggregateWorkspaceBytes = parsePositiveInteger(
    env.MAX_AGGREGATE_WORKSPACE_BYTES,
    "MAX_AGGREGATE_WORKSPACE_BYTES",
    8 * 1024 * 1024 * 1024
  );
  if (
    maxOutputBytes > maxWorkspaceBytes ||
    maxDownloadBytes > maxWorkspaceBytes ||
    maxRetainedJobs * maxWorkspaceBytes > maxAggregateWorkspaceBytes ||
    maxConcurrentJobs > maxRetainedJobs
  ) {
    throw new Error("Media size, workspace, and job limits are inconsistent.");
  }

  const defaultSuffix = process.platform === "win32" ? ".exe" : "";
  return {
    workerToken: requireWorkerToken(env.WORKER_AUTH_TOKEN),
    workerPort: parsePort(env.WORKER_PORT, "WORKER_PORT", 5001),
    ytDlpPath: resolveConfiguredExecutable(
      env.YTDLP_PATH,
      `yt-dlp${defaultSuffix}`,
      "YTDLP_PATH"
    ),
    ffmpegPath: resolveConfiguredExecutable(
      env.FFMPEG_PATH,
      `ffmpeg${defaultSuffix}`,
      "FFMPEG_PATH"
    ),
    ffmpegLocation: resolveConfiguredLocation(env.FFMPEG_LOCATION, "FFMPEG_LOCATION"),
    ffprobePath: resolveConfiguredExecutable(
      env.FFPROBE_PATH,
      `ffprobe${defaultSuffix}`,
      "FFPROBE_PATH"
    ),
    maxOutputBytes,
    maxDownloadBytes,
    maxWorkspaceBytes,
    maxAggregateWorkspaceBytes,
    maxRetainedJobs,
    maxConcurrentJobs,
    jobTimeoutMs: parsePositiveInteger(
      env.MEDIA_JOB_TIMEOUT_MS,
      "MEDIA_JOB_TIMEOUT_MS",
      30 * 60 * 1000
    ),
    processTimeoutMs: parsePositiveInteger(
      env.MEDIA_PROCESS_TIMEOUT_MS,
      "MEDIA_PROCESS_TIMEOUT_MS",
      10 * 60 * 1000
    ),
    analysisTimeoutMs: parsePositiveInteger(
      env.ANALYSIS_TIMEOUT_MS,
      "ANALYSIS_TIMEOUT_MS",
      60 * 1000
    ),
  };
}

module.exports = {
  loadWorkerConfig,
  parsePort,
  parsePositiveInteger,
  requireWorkerToken,
  resolveApiHost,
  resolveConfiguredExecutable,
  resolveConfiguredLocation,
};
