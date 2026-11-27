const fs = require("node:fs/promises");
const path = require("node:path");
const { runChildProcess } = require("../utils/childProcess");
const { MediaError } = require("../utils/mediaErrors");

const PROBE_TIMEOUT_MS = 30 * 1000;
const MAX_DURATION_SECONDS = 2 * 60 * 60;

function safeCodec(value) {
  return typeof value === "string" && /^[a-zA-Z0-9._+-]{1,64}$/.test(value)
    ? value
    : null;
}

function safeDimension(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function parsePositiveDuration(value) {
  let parsed;
  if (typeof value === "number") {
    parsed = value;
  } else if (
    typeof value === "string" &&
    /^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())
  ) {
    parsed = Number(value.trim());
  } else {
    return null;
  }
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parsePositiveInteger(value) {
  let parsed;
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    parsed = value;
  } else if (typeof value === "string" && /^\d+$/.test(value)) {
    parsed = Number(value);
  } else {
    return null;
  }
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseTimeBase(value) {
  if (typeof value !== "string") {
    return null;
  }
  const match = value.match(/^(\d+)\/(\d+)$/);
  if (!match) {
    return null;
  }
  const numerator = parsePositiveInteger(match[1]);
  const denominator = parsePositiveInteger(match[2]);
  return numerator === null || denominator === null ? null : { numerator, denominator };
}

function deriveStreamDuration(stream) {
  const durationTs = parsePositiveInteger(stream.duration_ts);
  const timeBase = parseTimeBase(stream.time_base);
  if (durationTs === null || !timeBase) {
    return null;
  }
  const duration = (durationTs * timeBase.numerator) / timeBase.denominator;
  return Number.isFinite(duration) && duration > 0 ? duration : null;
}

function hasField(object, field) {
  return object !== null &&
    typeof object === "object" &&
    Object.prototype.hasOwnProperty.call(object, field);
}

function durationDiagnostics(format, streams) {
  const streamDurationAvailable = streams.some((stream) => hasField(stream, "duration"));
  const durationTsAvailable = streams.some((stream) => hasField(stream, "duration_ts"));
  const timeBaseAvailable = streams.some((stream) => hasField(stream, "time_base"));
  return {
    formatDurationAvailable: hasField(format, "duration"),
    formatDurationValid: parsePositiveDuration(format && format.duration) !== null,
    streamDurationAvailable,
    streamDurationValid: streams.some(
      (stream) => parsePositiveDuration(stream.duration) !== null
    ),
    durationTsAvailable,
    durationTsValid: streams.some((stream) => parsePositiveInteger(stream.duration_ts) !== null),
    timeBaseAvailable,
    timeBaseValid: streams.some((stream) => parseTimeBase(stream.time_base) !== null),
    durationTsTimeBaseValid: streams.some((stream) => deriveStreamDuration(stream) !== null),
  };
}

async function rejectHtmlFile(filePath) {
  const file = await fs.open(filePath, "r");
  try {
    const prefix = Buffer.alloc(512);
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
    const text = prefix.subarray(0, bytesRead).toString("utf8").replace(/^\uFEFF/, "").trimStart();
    if (/^(?:<!doctype\s+html|<html\b|<head\b|<body\b)/i.test(text)) {
      throw new MediaError("HTML_SOURCE", "The URL returned a web page, not a media file.");
    }
    if (
      /^(?:#EXTM3U|ffconcat version|\[playlist\])/i.test(text) ||
      /<MPD(?:\s|>)/i.test(text)
    ) {
      throw new MediaError("INVALID_MEDIA", "Provide a direct media file, not a playlist.");
    }
  } finally {
    await file.close();
  }
}

async function probeMedia(filePath, options = {}) {
  if (typeof filePath !== "string" || filePath.trim().length === 0 || filePath.includes("\0")) {
    throw new MediaError("INVALID_MEDIA", "The source is not a supported media file.");
  }
  const resolvedPath = path.resolve(filePath);
  const fileStats = await fs.lstat(resolvedPath);
  if (fileStats.isSymbolicLink() || !fileStats.isFile()) {
    throw new MediaError("INVALID_MEDIA", "The source is not a supported media file.");
  }

  await rejectHtmlFile(resolvedPath);

  // Pass the validated local path directly so FFprobe can seek container/MP3 duration headers.
  const { stdout } = await runChildProcess(
    options.ffprobePath || process.env.FFPROBE_PATH || "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file",
      "-show_entries",
      "format=duration,format_name,format_long_name:format_tags=major_brand:stream=codec_type,codec_name,width,height,channels,duration,duration_ts,time_base",
      "-of",
      "json",
      "-i",
      resolvedPath,
    ],
    {
      timeoutMs: options.timeoutMs || PROBE_TIMEOUT_MS,
      maxStdoutBytes: 2 * 1024 * 1024,
      sensitivePaths: [filePath, resolvedPath],
      signal: options.signal,
      spawnImpl: options.spawnImpl,
    }
  );

  let result;
  try {
    result = JSON.parse(stdout);
  } catch {
    throw new MediaError("INVALID_MEDIA", "The source is not a supported media file.");
  }

  const streams = Array.isArray(result.streams)
    ? result.streams.filter(
        (stream) => stream !== null && typeof stream === "object" && !Array.isArray(stream)
      )
    : [];
  const videoStream = streams.find((stream) => stream.codec_type === "video");
  const audioStream = streams.find((stream) => stream.codec_type === "audio");
  if (!videoStream && !audioStream) {
    throw new MediaError("INVALID_MEDIA", "The source is not a supported media file.");
  }

  const format = result.format && typeof result.format === "object" ? result.format : null;
  const durations = [];
  const formatDuration = parsePositiveDuration(format && format.duration);
  if (formatDuration !== null) {
    durations.push(formatDuration);
  }
  for (const stream of streams) {
    const streamDuration = parsePositiveDuration(stream.duration);
    if (streamDuration !== null) {
      durations.push(streamDuration);
    } else {
      const derivedDuration = deriveStreamDuration(stream);
      if (derivedDuration !== null) {
        durations.push(derivedDuration);
      }
    }
  }
  const duration = durations.length > 0 ? Math.max(...durations) : null;
  if (duration === null) {
    if (["source", "final_mp3", "final_video"].includes(options.probePhase)) {
      console.error("Media probe duration unavailable:", {
        probePhase: options.probePhase,
        ...durationDiagnostics(format, streams),
      });
    }
    throw new MediaError("INVALID_MEDIA", "The media duration could not be determined.");
  }
  if (duration > MAX_DURATION_SECONDS) {
    throw new MediaError("DURATION_LIMIT", "The media file exceeds the 2-hour limit.");
  }

  const stats = await fs.stat(resolvedPath);
  const tags = format && format.tags;
  return {
    duration,
    container:
      typeof (format && format.format_name) === "string"
        ? format.format_name.slice(0, 128)
        : null,
    filenameMetadata: {
      formatName:
        typeof (format && format.format_name) === "string" && format.format_name.length <= 128
          ? format.format_name
          : null,
      formatLongName:
        typeof (format && format.format_long_name) === "string" &&
        format.format_long_name.length <= 128
          ? format.format_long_name
          : null,
      majorBrand:
        typeof (tags && tags.major_brand) === "string" && tags.major_brand.length <= 16
          ? tags.major_brand
          : null,
    },
    size: stats.size,
    video: videoStream
      ? {
          codec: safeCodec(videoStream.codec_name),
          width: safeDimension(videoStream.width),
          height: safeDimension(videoStream.height),
        }
      : null,
    audio: audioStream
      ? {
          codec: safeCodec(audioStream.codec_name),
          channels: safeDimension(audioStream.channels),
        }
      : null,
  };
}

module.exports = { probeMedia };
