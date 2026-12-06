const path = require("node:path");
const { runChildProcess } = require("../utils/childProcess");
const {
  isValidYtDlpFormatSelector,
} = require("./youtubeAnalysisService");
const { validateMediaUrl } = require("../utils/platformUrl");
const { loadWorkerConfig } = require("../utils/localConfig");
const { MediaError } = require("../utils/mediaErrors");

const COMMON_ARGS = [
  "--ignore-config",
  "--no-cache-dir",
  "--no-playlist",
  "--no-write-info-json",
  "--no-write-thumbnail",
  "--no-write-subs",
  "--no-write-auto-subs",
  "--no-write-description",
  "--no-colors",
  "--socket-timeout",
  "20",
  "--retries",
  "1",
  "--fragment-retries",
  "1",
  "--extractor-retries",
  "1",
  "--proxy",
  "",
  "--downloader",
  "native",
  "--js-runtimes",
  `node:${process.execPath}`,
];
const PROGRESS_PREFIX = "DOWNLY_PROGRESS ";

function ytDlpEnvironment(source = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(source)) {
    if (
      !/^(?:HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|YTDLP_.*|PYTHONPATH|PYTHONHOME)$/i.test(key)
    ) {
      env[key] = value;
    }
  }
  return env;
}

function canonicalMediaUrl(input) {
  return validateMediaUrl(input);
}

function baseArgs(config) {
  const args = [...COMMON_ARGS];
  if (config.ffmpegLocation) {
    args.push("--ffmpeg-location", config.ffmpegLocation);
  }
  return args;
}

function postProcessingFailureCategory(stderr) {
  const text = typeof stderr === "string" ? stderr.toLowerCase() : "";
  if (
    /ffmpeg-location\s+\[path\]|ffmpeg-location[\s\S]{0,160}(?:does not exist|not found|invalid)|ffmpeg(?:\.exe)?\s+(?:not found|is not installed)|continuing without ffmpeg/.test(
      text
    )
  ) {
    return "ffmpeg_unavailable";
  }
  if (
    /(?:merge|merging)[\s\S]{0,160}(?:error|failed|failure|unable)|(?:error|failed|failure|unable)[\s\S]{0,160}(?:merge|merging)/.test(
      text
    )
  ) {
    return "merge_failed";
  }
  if (/postprocessing|post-processing/.test(text)) {
    return "postprocessing_failed";
  }
  return null;
}

function logPostProcessingDiagnostic(stderr, stage, platform) {
  const category = postProcessingFailureCategory(stderr);
  if (category) {
    console.error(`${platform} post-processing diagnostic:`, { stage, category });
  }
}

function logYtDlpFailure(error, stage, platform) {
  const stderr = error && error.diagnostics && error.diagnostics.stderrExcerpt;
  if (typeof stderr === "string" && stderr.trim()) {
    console.error("yt-dlp process failed:", { platform, stage, stderr });
  }
}

function makeProgressHandler(onProgress) {
  let pending = "";
  return (chunk) => {
    pending += chunk.toString("utf8");
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() || "";
    for (const line of lines) {
      if (!line.startsWith(PROGRESS_PREFIX)) {
        continue;
      }
      const progressText = line.slice(PROGRESS_PREFIX.length);
      const percentText = progressText.match(/(-?\d+(?:\.\d+)?)%/);
      const percent = percentText ? Number(percentText[1]) : Number.NaN;
      if (Number.isFinite(percent)) {
        onProgress(Math.max(0, Math.min(99, Math.floor(percent))));
      }
    }
  };
}

async function extractMediaInfo(inputUrl, options = {}) {
  const config = options.config || loadWorkerConfig();
  const validated = canonicalMediaUrl(inputUrl);
  let result;
  try {
    result = await runChildProcess(
      config.ytDlpPath,
      [
        ...baseArgs(config),
        "--no-progress",
        "--skip-download",
        "--dump-single-json",
        "--",
        validated.url,
      ],
      {
        timeoutMs: options.timeoutMs || config.analysisTimeoutMs,
        maxStdoutBytes: options.maxStdoutBytes || 4 * 1024 * 1024,
        maxStderrBytes: 64 * 1024,
        signal: options.signal,
        spawnImpl: options.spawnImpl,
        env: ytDlpEnvironment(options.env),
      }
    );
  } catch (error) {
    logYtDlpFailure(error, "analysis", validated.platform);
    if (error.code === "PROCESSING_CANCELLED") {
      throw error;
    }
    if (error.code === "PROCESSING_TIMEOUT") {
      throw new MediaError("ANALYSIS_TIMEOUT", "Media analysis exceeded its time limit.");
    }
    throw new MediaError(
      "YOUTUBE_ANALYSIS_FAILED",
      "The media is unavailable, private, or unsupported."
    );
  }

  let info;
  try {
    info = JSON.parse(result.stdout);
  } catch {
    throw new MediaError("INVALID_ANALYSIS", "The media source returned invalid analysis metadata.");
  }
  if (!info || info._type === "playlist" || Array.isArray(info.entries)) {
    throw new MediaError("UNSUPPORTED_URL", "Playlists are not supported.");
  }
  const formats = Array.isArray(info.formats)
    ? info.formats.map((format) => {
        if (!format || typeof format !== "object" || Array.isArray(format)) {
          return format;
        }
        return {
          format_id: format.format_id,
          ext: format.ext,
          height: format.height,
          vcodec: format.vcodec,
          acodec: format.acodec,
          tbr: format.tbr,
          fps: format.fps,
          has_drm: format.has_drm,
        };
      })
    : info.formats;
  return {
    extractor_key: info.extractor_key,
    id: info.id,
    title: info.title,
    thumbnail: info.thumbnail,
    duration: info.duration,
    formats,
  };
}

async function downloadMediaFormat(inputUrl, selector, workspace, options = {}) {
  const config = options.config || loadWorkerConfig();
  const validated = canonicalMediaUrl(inputUrl);
  if (!isValidYtDlpFormatSelector(selector)) {
    throw new MediaError("INVALID_FORMAT", "The selected format is invalid.");
  }
  const outputTemplate = path.join(workspace.directory, "download-%(format_id)s.%(ext)s");
  const args = [
    ...baseArgs(config),
    "--newline",
    "--no-part",
    "--fixup",
    "never",
    "--no-mtime",
    "--max-filesize",
    String(Math.min(config.maxDownloadBytes, config.maxOutputBytes)),
    "--format",
    selector,
    "--output",
    outputTemplate,
    "--print",
    "after_move:filepath",
    "--progress-template",
    `download:${PROGRESS_PREFIX}%(progress._percent_str)s`,
  ];
  if (selector.includes("+")) {
    args.push("--merge-output-format", "mkv");
  }
  args.push("--", validated.url);

  let result;
  try {
    result = await runChildProcess(config.ytDlpPath, args, {
      timeoutMs: options.timeoutMs || config.jobTimeoutMs,
      maxStdoutBytes: 64 * 1024,
      maxStderrBytes: 256 * 1024,
      onStderrChunk: makeProgressHandler(options.onProgress || (() => {})),
      signal: options.signal,
      spawnImpl: options.spawnImpl,
      env: ytDlpEnvironment(options.env),
    });
  } catch (error) {
    logYtDlpFailure(error, "download", validated.platform);
    logPostProcessingDiagnostic(
      error && error.diagnostics && error.diagnostics.stderrExcerpt,
      "failed",
      validated.platform
    );
    if (error.code === "PROCESSING_CANCELLED") {
      throw error;
    }
    if (error.code === "PROCESSING_TIMEOUT") {
      throw new MediaError("DOWNLOAD_TIMEOUT", "The media download exceeded its time limit.");
    }
    if (error.code === "OUTPUT_TOO_LARGE" || error.code === "FILE_TOO_LARGE") {
      throw new MediaError("OUTPUT_TOO_LARGE", "The media output exceeds the configured size limit.");
    }
    if (/filesize.{0,32}(?:limit|large)|(?:limit|large).{0,32}filesize/i.test(
      error.diagnostics && error.diagnostics.stderrExcerpt
    )) {
      throw new MediaError("OUTPUT_TOO_LARGE", "The media output exceeds the configured size limit.");
    }
    throw new MediaError(
      "YOUTUBE_DOWNLOAD_FAILED",
      "The media or selected format is unavailable or unsupported."
    );
  }
  logPostProcessingDiagnostic(result.stderr, "completed", validated.platform);
  const printedPaths = result.stdout
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (printedPaths.length !== 1) {
    throw new MediaError("INVALID_MEDIA", "The downloaded output could not be validated.");
  }
  return {
    outputTemplate,
    printedPath: printedPaths[0],
    stderr: result.stderr,
  };
}

const extractYouTubeInfo = extractMediaInfo;
const downloadYouTubeFormat = downloadMediaFormat;

module.exports = {
  downloadMediaFormat,
  downloadYouTubeFormat,
  extractMediaInfo,
  extractYouTubeInfo,
  ytDlpEnvironment,
};
