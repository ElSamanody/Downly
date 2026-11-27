const crypto = require("node:crypto");
const { MediaError } = require("../utils/mediaErrors");

const ANALYSIS_TTL_MS = 15 * 60 * 1000;
const MAX_ANALYSES = 500;
const MAX_DURATION_SECONDS = 2 * 60 * 60;
const MAX_VIDEO_HEIGHT = 8640;
const YOUTUBE_FORMAT_ID_PATTERN = /^[1-9][0-9]{0,5}$/;
const VIDEO_CODEC_PATTERN =
  /^(?:avc[13]?|h26[45]|hevc|hev1|hvc1|vp(?:8|9|08|09)|av1|av01|mpeg[124]video|mpeg4|mp4v|theora|prores|dnx(?:hd|hr)|vc-?1|wmv[123]|mjpeg|jpeg2000|ffv1|huffyuv|rawvideo|cineform|rv(?:30|40)|svq3)(?:[._-][a-z0-9]+)*$/i;
const AUDIO_CODEC_PATTERN =
  /^(?:mp4a|aac|mp[123]|opus|vorbis|flac|alac|ac-?3|e-?ac-?3|ec-?3|dts(?:hd|ma)?|truehd|pcm_[a-z0-9_]+|wavpack|wma[123]?|amr_(?:nb|wb)|speex|ape|atrac3p?|gsm|adpcm_[a-z0-9_]+|musepack|nellymoser|cook|ra_(?:144|288))(?:[._-][a-z0-9]+)*$/i;
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);
const analyses = new Map();

function mediaError(code, message) {
  return new MediaError(code, message);
}

function validateYouTubeUrl(input) {
  if (typeof input !== "string" || input.length === 0 || input.length > 2048) {
    throw mediaError("INVALID_URL", "Provide a valid YouTube video URL.");
  }

  let url;
  try {
    url = new URL(input);
  } catch {
    throw mediaError("INVALID_URL", "Provide a valid YouTube video URL.");
  }

  const hostname = url.hostname.toLowerCase();
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !YOUTUBE_HOSTS.has(hostname)
  ) {
    throw mediaError("UNSUPPORTED_URL", "Only public YouTube video URLs are supported.");
  }

  const match =
    hostname === "youtu.be"
      ? url.pathname.match(/^\/([A-Za-z0-9_-]{11})\/?$/)
      : url.pathname === "/watch"
        ? [null, url.searchParams.get("v")]
        : url.pathname.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})\/?$/);
  const videoId = match && match[1];
  if (typeof videoId !== "string" || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    throw mediaError("UNSUPPORTED_URL", "Only public YouTube video URLs are supported.");
  }

  return {
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

function safeText(value, maxLength) {
  if (typeof value !== "string") {
    return null;
  }
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return text && text.length <= maxLength ? text : null;
}

function safeThumbnail(value) {
  if (typeof value !== "string" || value.length > 2048) {
    return null;
  }

  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const trustedHost =
      hostname === "ytimg.com" ||
      hostname.endsWith(".ytimg.com") ||
      hostname === "ggpht.com" ||
      hostname.endsWith(".ggpht.com");
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !trustedHost
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function validFormatId(value) {
  return typeof value === "string" && YOUTUBE_FORMAT_ID_PATTERN.test(value);
}

function codecPresent(value, supportedCodecs) {
  if (typeof value !== "string") {
    return false;
  }
  const codec = value.trim();
  return codec.length > 0 && codec.toLowerCase() !== "none" && supportedCodecs.test(codec);
}

function isH264Codec(value) {
  return typeof value === "string" && /^(?:avc[13]?|h264)(?:[._-][a-z0-9]+)*$/i.test(value.trim());
}

function isAacCodec(value) {
  return typeof value === "string" && /^(?:aac|mp4a)(?:[._-][a-z0-9]+)*$/i.test(value.trim());
}

function isMp3Codec(value) {
  return typeof value === "string" && /^mp3(?:[._-][a-z0-9]+)*$/i.test(value.trim());
}

function compareVideoFormats(left, right) {
  if (left.compatibilityRank !== right.compatibilityRank) {
    return left.compatibilityRank - right.compatibilityRank;
  }
  const bitrateDifference = (Number(right.tbr) || 0) - (Number(left.tbr) || 0);
  if (bitrateDifference !== 0) {
    return bitrateDifference;
  }
  return (Number(right.fps) || 0) - (Number(left.fps) || 0);
}

function normalizeYtDlpInfo(info, expectedVideoId) {
  if (
    !info ||
    typeof info !== "object" ||
    Array.isArray(info) ||
    typeof info.extractor_key !== "string" ||
    info.extractor_key.toLowerCase() !== "youtube" ||
    typeof expectedVideoId !== "string" ||
    info.id !== expectedVideoId ||
    !Array.isArray(info.formats)
  ) {
    throw mediaError("INVALID_ANALYSIS", "The YouTube analysis result is invalid.");
  }

  const title = safeText(info.title, 300);
  if (!title) {
    throw mediaError("INVALID_ANALYSIS", "The YouTube analysis result is invalid.");
  }

  const duration = info.duration;
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) {
    throw mediaError("INVALID_ANALYSIS", "The YouTube analysis result is invalid.");
  }
  if (duration > MAX_DURATION_SECONDS) {
    throw mediaError("DURATION_LIMIT", "The video exceeds the 2-hour limit.");
  }

  const videoByHeight = new Map();
  const audioFormats = new Map();
  for (const format of info.formats) {
    if (
      !format ||
      typeof format !== "object" ||
      Array.isArray(format) ||
      format.has_drm === true ||
      !validFormatId(format.format_id)
    ) {
      continue;
    }

    const hasVideo = codecPresent(format.vcodec, VIDEO_CODEC_PATTERN);
    const hasAudio = codecPresent(format.acodec, AUDIO_CODEC_PATTERN);
    if (hasAudio && !hasVideo) {
      audioFormats.set(format.format_id, {
        formatId: format.format_id,
        codec: format.acodec,
        tbr: Number.isFinite(format.tbr) && format.tbr > 0 ? format.tbr : 0,
      });
    }
    if (
      !hasVideo ||
      !Number.isInteger(format.height) ||
      format.height <= 0 ||
      format.height > MAX_VIDEO_HEIGHT
    ) {
      continue;
    }

    const h264 = isH264Codec(format.vcodec);
    const aac = isAacCodec(format.acodec);
    const candidate = {
      formatId: format.format_id,
      height: format.height,
      hasAudio,
      h264,
      aac,
      compatibilityRank: h264 && aac ? 0 : h264 && !hasAudio ? 1 : h264 ? 2 : aac ? 3 : 4,
      tbr: Number.isFinite(format.tbr) && format.tbr > 0 ? format.tbr : 0,
      fps: Number.isFinite(format.fps) && format.fps > 0 ? format.fps : 0,
    };
    const current = videoByHeight.get(candidate.height);
    if (!current || compareVideoFormats(candidate, current) < 0) {
      videoByHeight.set(candidate.height, candidate);
    }
  }

  const orderedAudioFormats = Array.from(audioFormats.values()).sort((left, right) => {
    const codecRank = (codec) => (isMp3Codec(codec) ? 0 : isAacCodec(codec) ? 1 : 2);
    return codecRank(left.codec) - codecRank(right.codec) || right.tbr - left.tbr;
  });
  const preferredVideoAudioFormat =
    orderedAudioFormats.find(({ codec }) => isAacCodec(codec)) || orderedAudioFormats[0];
  const videoOptions = Array.from(videoByHeight.values())
    .sort((left, right) => right.height - left.height)
    .map((format) => {
      const needsSeparateAudio = !format.hasAudio && preferredVideoAudioFormat;
      return {
        height: format.height,
        label: `${format.height}p`,
        selector: needsSeparateAudio
          ? `${format.formatId}+${preferredVideoAudioFormat.formatId}`
          : format.formatId,
      };
    });

  const audioOptions =
    orderedAudioFormats.length > 0
      ? [
          {
            format: "mp3",
            label: "MP3",
            sourceFormatIds: orderedAudioFormats.map(({ formatId }) => formatId),
          },
        ]
      : [];

  if (videoOptions.length === 0 && audioOptions.length === 0) {
    throw mediaError("NO_SUPPORTED_FORMATS", "No supported video or audio formats were found.");
  }

  return {
    title,
    thumbnail: safeThumbnail(info.thumbnail),
    duration,
    platform: "YouTube",
    videoOptions,
    audioOptions,
  };
}

function publicAnalysis(record) {
  return {
    analysisId: record.analysisId,
    title: record.title,
    thumbnail: record.thumbnail,
    duration: record.duration,
    platform: record.platform,
    videoOptions: record.videoOptions.map((option) => ({ ...option })),
    audioOptions: record.audioOptions.map((option) => ({ ...option })),
    expiresAt: record.expiresAt,
  };
}

function expireAnalyses(now = Date.now()) {
  let removed = 0;
  for (const [analysisId, record] of analyses) {
    if (record.expiresAt <= now) {
      analyses.delete(analysisId);
      removed += 1;
    }
  }
  return removed;
}

function createAnalysis(info, expectedVideoId, now = Date.now()) {
  expireAnalyses(now);
  if (analyses.size >= MAX_ANALYSES) {
    throw mediaError("ANALYSIS_CAPACITY", "Analysis capacity is full. Try again later.");
  }

  const normalized = normalizeYtDlpInfo(info, expectedVideoId);
  const analysisId = crypto.randomBytes(32).toString("hex");
  const formats = new Map();
  const videoOptions = normalized.videoOptions.map(({ selector, ...option }) => {
    const formatKey = crypto.randomBytes(16).toString("hex");
    formats.set(formatKey, { mode: "video", selector, height: option.height });
    return { ...option, formatKey };
  });
  const audioOptions = normalized.audioOptions.map(({ format, sourceFormatIds }) => {
    const formatKey = crypto.randomBytes(16).toString("hex");
    formats.set(formatKey, { mode: "audio", format, sourceFormatIds });
    return { formatKey, label: "MP3" };
  });

  const record = {
    analysisId,
    videoId: expectedVideoId,
    title: normalized.title,
    thumbnail: normalized.thumbnail,
    duration: normalized.duration,
    platform: normalized.platform,
    videoOptions,
    audioOptions,
    formats,
    expiresAt: now + ANALYSIS_TTL_MS,
  };
  analyses.set(analysisId, record);
  return publicAnalysis(record);
}

function getAnalysisRecord(analysisId, now = Date.now()) {
  if (typeof analysisId !== "string" || !/^[a-f0-9]{64}$/.test(analysisId)) {
    throw mediaError("INVALID_ANALYSIS_ID", "The analysis identifier is invalid.");
  }

  const record = analyses.get(analysisId);
  if (!record) {
    throw mediaError("ANALYSIS_NOT_FOUND", "The analysis was not found.");
  }
  if (record.expiresAt <= now) {
    analyses.delete(analysisId);
    throw mediaError("ANALYSIS_EXPIRED", "The analysis has expired. Analyze the video again.");
  }
  return record;
}

function getAnalysis(analysisId, now = Date.now()) {
  return publicAnalysis(getAnalysisRecord(analysisId, now));
}

function getAnalysisVideoUrl(analysisId, now = Date.now()) {
  const record = getAnalysisRecord(analysisId, now);
  return `https://www.youtube.com/watch?v=${record.videoId}`;
}

function resolveFormatSelection(analysisId, mode, formatKey, now = Date.now()) {
  if (mode !== "video" && mode !== "audio") {
    throw mediaError("INVALID_MODE", "Choose either video or audio.");
  }
  if (typeof formatKey !== "string" || !/^[a-f0-9]{32}$/.test(formatKey)) {
    throw mediaError("INVALID_FORMAT", "The selected format is invalid.");
  }

  const record = getAnalysisRecord(analysisId, now);
  const format = record.formats.get(formatKey);
  if (!format || format.mode !== mode) {
    throw mediaError("INVALID_FORMAT", "The selected format is not available.");
  }
  return {
    analysisId,
    mode,
    formatKey,
    format: { ...format },
  };
}

module.exports = {
  ANALYSIS_TTL_MS,
  createAnalysis,
  expireAnalyses,
  getAnalysis,
  getAnalysisVideoUrl,
  normalizeYtDlpInfo,
  resolveFormatSelection,
  validateYouTubeUrl,
};
