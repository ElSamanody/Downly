const crypto = require("node:crypto");
const { MediaError } = require("../utils/mediaErrors");
const { getPlatformAdapter } = require("../utils/platformUrl");

const ANALYSIS_TTL_MS = 15 * 60 * 1000;
const MAX_ANALYSES = 500;
const MAX_DURATION_SECONDS = 2 * 60 * 60;
const MAX_VIDEO_HEIGHT = 8640;
const MAX_SELECTOR_FORMAT_IDS = 32;
const MAX_FORMAT_SELECTOR_LENGTH = 4096;
const FORMAT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RESERVED_FORMAT_IDS = new Set([
  "a",
  "all",
  "b",
  "ba",
  "bestaudio",
  "bestvideo",
  "bv",
  "mergeall",
  "w",
  "wa",
  "worst",
  "worstaudio",
  "worstvideo",
  "wv",
]);
const VIDEO_CODEC_PATTERN =
  /^(?:avc[13]?|h26[45]|hevc|hev1|hvc1|vp(?:8|9|08|09)|av1|av01|mpeg[124]video|mpeg4|mp4v|theora|prores|dnx(?:hd|hr)|vc-?1|wmv[123]|mjpeg|jpeg2000|ffv1|huffyuv|rawvideo|cineform|rv(?:30|40)|svq3)(?:[._-][a-z0-9]+)*$/i;
const AUDIO_CODEC_PATTERN =
  /^(?:mp4a|aac|mp[123]|opus|vorbis|flac|alac|ac-?3|e-?ac-?3|ec-?3|dts(?:hd|ma)?|truehd|pcm_[a-z0-9_]+|wavpack|wma[123]?|amr_(?:nb|wb)|speex|ape|atrac3p?|gsm|adpcm_[a-z0-9_]+|musepack|nellymoser|cook|ra_(?:144|288))(?:[._-][a-z0-9]+)*$/i;
const analyses = new Map();

function mediaError(code, message) {
  return new MediaError(code, message);
}

function safeText(value, maxLength) {
  if (typeof value !== "string") {
    return null;
  }
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return text && text.length <= maxLength ? text : null;
}

function safeThumbnail(value, platform) {
  const adapter = getPlatformAdapter(platform);
  if (!adapter || !adapter.validateThumbnail(value)) {
    return null;
  }

  try {
    const url = new URL(value);
    return url.toString();
  } catch {
    return null;
  }
}

function validFormatId(value) {
  return (
    typeof value === "string" &&
    FORMAT_ID_PATTERN.test(value) &&
    !RESERVED_FORMAT_IDS.has(value.toLowerCase())
  );
}

function codecStatus(value, supportedCodecs) {
  if (typeof value !== "string") {
    return "invalid";
  }
  const codec = value.trim();
  if (!codec) {
    return "none";
  }
  if (codec.toLowerCase() === "none") {
    return "none";
  }
  return supportedCodecs.test(codec) ? "supported" : "unsupported";
}

function isValidYtDlpFormatSelector(selector) {
  if (
    typeof selector !== "string" ||
    selector.length === 0 ||
    selector.length > MAX_FORMAT_SELECTOR_LENGTH
  ) {
    return false;
  }

  const plusCount = (selector.match(/\+/g) || []).length;
  if (plusCount > 0) {
    if (plusCount !== 1 || selector.includes("/")) {
      return false;
    }
    const [videoFormatId, audioFormatId] = selector.split("+");
    return validFormatId(videoFormatId) && validFormatId(audioFormatId);
  }

  const formatIds = selector.split("/");
  return (
    formatIds.length <= MAX_SELECTOR_FORMAT_IDS &&
    formatIds.every(validFormatId)
  );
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

function normalizeYtDlpInfo(info, expectedMediaId, platform = "YouTube") {
  const adapter = getPlatformAdapter(platform);
  if (
    !adapter ||
    !adapter.validateMediaIdentity(info, expectedMediaId) ||
    !Array.isArray(info.formats)
  ) {
    throw mediaError("INVALID_ANALYSIS", "The media analysis result is invalid.");
  }

  const title = safeText(info.title, 300);
  if (!title) {
    throw mediaError("INVALID_ANALYSIS", "The media analysis result is invalid.");
  }

  const duration =
    typeof info.duration === "number" &&
    Number.isFinite(info.duration) &&
    info.duration > 0
      ? info.duration
      : null;
  if (duration !== null && duration > MAX_DURATION_SECONDS) {
    throw mediaError("DURATION_LIMIT", "The media exceeds the 2-hour limit.");
  }

  const videoByHeight = new Map();
  const audioFormats = new Map();
  const combinedAudioFormats = new Map();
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

    const videoStatus = codecStatus(format.vcodec, VIDEO_CODEC_PATTERN);
    const audioStatus = codecStatus(format.acodec, AUDIO_CODEC_PATTERN);
    if (
      !["none", "supported"].includes(videoStatus) ||
      !["none", "supported"].includes(audioStatus)
    ) {
      continue;
    }
    const hasVideo = videoStatus === "supported";
    const hasAudio = audioStatus === "supported";
    if (hasAudio && !hasVideo) {
      audioFormats.set(format.format_id, {
        formatId: format.format_id,
        codec: format.acodec,
        tbr: Number.isFinite(format.tbr) && format.tbr > 0 ? format.tbr : 0,
      });
    }
    if (hasAudio && hasVideo) {
      combinedAudioFormats.set(format.format_id, {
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
    .flatMap((format) => {
      if (!format.hasAudio && !preferredVideoAudioFormat) {
        return [];
      }

      const selector = format.hasAudio
        ? format.formatId
        : `${format.formatId}+${preferredVideoAudioFormat.formatId}`;
      if (!isValidYtDlpFormatSelector(selector)) {
        return [];
      }
      return [{
        height: format.height,
        label: `${format.height}p`,
        selector,
      }];
    });

  const audioSourceFormats =
    orderedAudioFormats.length > 0
      ? orderedAudioFormats
      : platform === "YouTube"
        ? []
        : Array.from(combinedAudioFormats.values())
            .sort((left, right) => right.tbr - left.tbr)
            .slice(0, 1);
  const audioSourceFormatIds = audioSourceFormats
    .slice(0, MAX_SELECTOR_FORMAT_IDS)
    .map(({ formatId }) => formatId);
  const audioOptions =
    audioSourceFormatIds.length > 0 &&
    isValidYtDlpFormatSelector(audioSourceFormatIds.join("/"))
      ? [
          {
            format: "mp3",
            label: "MP3",
            sourceFormatIds: audioSourceFormatIds,
          },
        ]
      : [];

  if (videoOptions.length === 0 && audioOptions.length === 0) {
    throw mediaError("NO_SUPPORTED_FORMATS", "No supported video or audio formats were found.");
  }

  return {
    title,
    thumbnail: safeThumbnail(info.thumbnail, platform),
    duration,
    platform,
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

function createAnalysis(
  info,
  expectedMediaId,
  platformOrNow = "YouTube",
  mediaUrl,
  now = Date.now()
) {
  const platform = typeof platformOrNow === "string" ? platformOrNow : "YouTube";
  if (typeof platformOrNow === "number") {
    now = platformOrNow;
  }
  expireAnalyses(now);
  if (analyses.size >= MAX_ANALYSES) {
    throw mediaError("ANALYSIS_CAPACITY", "Analysis capacity is full. Try again later.");
  }

  const normalized = normalizeYtDlpInfo(info, expectedMediaId, platform);
  const validatedMediaUrl =
    mediaUrl ||
    (platform === "YouTube"
      ? `https://www.youtube.com/watch?v=${expectedMediaId}`
      : null);
  if (typeof validatedMediaUrl !== "string") {
    throw mediaError("INVALID_ANALYSIS", "The media analysis result is invalid.");
  }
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
    mediaId: expectedMediaId,
    mediaUrl: validatedMediaUrl,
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

function getAnalysisMediaUrl(analysisId, now = Date.now()) {
  const record = getAnalysisRecord(analysisId, now);
  return record.mediaUrl;
}

const getAnalysisVideoUrl = getAnalysisMediaUrl;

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
  getAnalysisMediaUrl,
  getAnalysisVideoUrl,
  isValidYtDlpFormatSelector,
  normalizeYtDlpInfo,
  resolveFormatSelection,
};
