const { runChildProcess } = require("../utils/childProcess");
const { MediaError } = require("../utils/mediaErrors");

const CONVERSION_TIMEOUT_MS = 20 * 60 * 1000;
const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

function parseProgressTime(value) {
  const parts = value.split(":");
  if (parts.length !== 3) {
    return null;
  }
  const seconds = Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  return Number.isFinite(seconds) ? seconds : null;
}

function progressHandler(duration, onProgress) {
  let progressBuffer = "";
  let latestTime = null;
  return (chunk) => {
    progressBuffer += chunk.toString("utf8");
    const lines = progressBuffer.split(/\r?\n/);
    progressBuffer = lines.pop() || "";

    for (const line of lines) {
      const separator = line.indexOf("=");
      if (separator < 0) {
        continue;
      }
      const key = line.slice(0, separator);
      const value = line.slice(separator + 1);
      if (key === "out_time_us" || key === "out_time_ms") {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
          latestTime = parsed / 1_000_000;
        }
      } else if (key === "out_time") {
        latestTime = parseProgressTime(value);
      }

      if (latestTime !== null) {
        const percent = Math.max(0, Math.min(99, Math.floor((latestTime / duration) * 100)));
        onProgress(percent);
      }
    }
  };
}

async function runConversion(
  inputPath,
  outputPath,
  duration,
  outputArgs,
  outputFormat,
  onProgress,
  options
) {
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new MediaError("INVALID_MEDIA", "The media duration could not be determined.");
  }
  await runChildProcess(
    options.ffmpegPath || process.env.FFMPEG_PATH || "ffmpeg",
    [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-protocol_whitelist",
      "pipe",
      "-i",
      "pipe:0",
      ...outputArgs,
      "-threads",
      "2",
      "-progress",
      "pipe:1",
      "-nostats",
      "-f",
      outputFormat,
      "pipe:3",
    ],
    {
      timeoutMs: options.timeoutMs || CONVERSION_TIMEOUT_MS,
      maxStdoutBytes: 1024 * 1024,
      maxStderrBytes: 64 * 1024,
      maxOutputBytes: options.maxOutputBytes || DEFAULT_MAX_OUTPUT_BYTES,
      onStdoutChunk: progressHandler(duration, onProgress),
      inputPath,
      outputPath,
      signal: options.signal,
      spawnImpl: options.spawnImpl,
    }
  );
}

async function convertAudio(
  inputPath,
  outputPath,
  duration,
  format,
  onProgress = () => {},
  options = {}
) {
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new MediaError("INVALID_MEDIA", "The media duration could not be determined.");
  }
  if (format !== "mp3" && format !== "m4a") {
    throw new MediaError("INVALID_FORMAT", "The requested audio format is not supported.");
  }

  const ffmpegArgs = [
    "-map",
    "0:a:0",
    "-vn",
    "-map_metadata",
    "-1",
    "-c:a",
    format === "mp3" ? (options.copyAudio ? "copy" : "libmp3lame") : "aac",
  ];
  if (format !== "mp3" || !options.copyAudio) {
    ffmpegArgs.push("-b:a", "192k");
  }
  if (format === "m4a") {
    ffmpegArgs.push("-movflags", "+frag_keyframe+empty_moov");
  }
  await runConversion(
    inputPath,
    outputPath,
    duration,
    ffmpegArgs,
    format === "mp3" ? "mp3" : "mp4",
    onProgress,
    options
  );
}

async function convertToMp4(
  inputPath,
  outputPath,
  duration,
  sourceMetadata,
  onProgress = () => {},
  options = {}
) {
  if (!sourceMetadata || !sourceMetadata.video || !sourceMetadata.audio) {
    throw new MediaError("INVALID_MEDIA", "The media must contain video and audio streams.");
  }

  const args = ["-map", "0:v:0", "-map", "0:a:0", "-map_metadata", "-1"];
  if (sourceMetadata.video.codec === "h264") {
    args.push("-c:v", "copy");
  } else {
    args.push("-c:v", "libx264", "-preset", "medium", "-crf", "20");
  }
  if (sourceMetadata.audio.codec === "aac") {
    args.push("-c:a", "copy");
  } else {
    args.push("-c:a", "aac", "-b:a", "192k");
  }
  args.push("-movflags", "+frag_keyframe+empty_moov");
  await runConversion(inputPath, outputPath, duration, args, "mp4", onProgress, options);
}

function convertToMp3(inputPath, outputPath, duration, onProgress = () => {}, options = {}) {
  return convertAudio(inputPath, outputPath, duration, "mp3", onProgress, options);
}

function convertToM4a(inputPath, outputPath, duration, onProgress = () => {}, options = {}) {
  return convertAudio(inputPath, outputPath, duration, "m4a", onProgress, options);
}

module.exports = { convertToM4a, convertToMp3, convertToMp4 };
