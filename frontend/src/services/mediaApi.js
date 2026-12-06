const DEFAULT_API_BASE_URL = "http://127.0.0.1:5000";

function getApiBaseUrl() {
  return (
    import.meta.env?.VITE_API_BASE_URL ||
    DEFAULT_API_BASE_URL
  ).replace(/\/+$/, "");
}

function buildApiUrl(url) {
  if (/^https?:\/\//i.test(url)) {
    return url;
  }

  const baseUrl = getApiBaseUrl();
  if (/^https?:\/\//i.test(baseUrl)) {
    return new URL(url.startsWith("/") ? url : `/${url}`, `${baseUrl}/`).toString();
  }

  return url.startsWith("/") ? url : `/${url}`;
}

export function resolveDownloadUrl(downloadUrl) {
  if (downloadUrl === null || downloadUrl === undefined || downloadUrl === "") {
    return null;
  }
  if (typeof downloadUrl !== "string" || downloadUrl.length > 512 || downloadUrl.startsWith("//")) {
    throw new MediaApiError({
      code: "INVALID_RESPONSE",
      message: "The media service returned an invalid download link.",
    });
  }
  let url;
  try {
    url = new URL(buildApiUrl(downloadUrl));
  } catch {
    throw new MediaApiError({
      code: "INVALID_RESPONSE",
      message: "The media service returned an invalid download link.",
    });
  }
  const apiBase = new URL(getApiBaseUrl());
  if (
    url.origin !== apiBase.origin ||
    !/^\/api\/media\/jobs\/[a-f0-9]{64}\/download$/.test(url.pathname) ||
    !["video", "mp3"].includes(url.searchParams.get("format")) ||
    [...url.searchParams.keys()].some((key) => key !== "format")
  ) {
    throw new MediaApiError({
      code: "INVALID_RESPONSE",
      message: "The media service returned an invalid download link.",
    });
  }
  return url.toString();
}

export class MediaApiError extends Error {
  constructor(payload, status = null) {
    const backendError = payload?.error ?? payload;
    super(backendError?.message || "The media request failed.");
    this.name = "MediaApiError";
    this.code =
      backendError?.code ||
      (status >= 400 ? "REQUEST_FAILED" : "UNKNOWN_ERROR");
    this.status = status;
    this.details = backendError;
  }
}

async function readResponse(response) {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    return response.json();
  }

  const text = await response.text();
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

async function requestJson(url, options = {}) {
  let response;
  try {
    response = await fetch(buildApiUrl(url), options);
  } catch (error) {
    if (error?.name === "AbortError") {
      throw error;
    }
    throw new MediaApiError(
      { code: "NETWORK_ERROR", message: "The media service could not be reached." },
      null
    );
  }

  let payload;
  try {
    payload = await readResponse(response);
  } catch {
    throw new MediaApiError(
      { code: "INVALID_RESPONSE", message: "The media service returned an invalid response." },
      response.status
    );
  }

  if (!response.ok) {
    throw new MediaApiError(payload, response.status);
  }

  if (!payload) {
    throw new MediaApiError(
      { code: "INVALID_RESPONSE", message: "The media service returned an empty response." },
      response.status
    );
  }

  return payload;
}

function hasExactKeys(value, keys) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

const THUMBNAIL_HOSTS_BY_PLATFORM = {
  YouTube: ["ytimg.com", "ggpht.com"],
  TikTok: ["tiktokcdn.com", "tiktokcdn-us.com", "tiktokcdn-eu.com", "ibyteimg.com"],
  Instagram: ["cdninstagram.com", "fbcdn.net"],
  Facebook: ["fbcdn.net"],
  X: ["twimg.com"],
};

function isSafeThumbnail(value, platform) {
  if (value === null) {
    return true;
  }
  if (typeof value !== "string" || value.length > 2048) {
    return false;
  }

  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const trustedHosts = Object.prototype.hasOwnProperty.call(
      THUMBNAIL_HOSTS_BY_PLATFORM,
      platform
    )
      ? THUMBNAIL_HOSTS_BY_PLATFORM[platform]
      : [];
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      trustedHosts.some(
        (host) => hostname === host || hostname.endsWith(`.${host}`)
      )
    );
  } catch {
    return false;
  }
}

function isVideoOption(option) {
  return (
    hasExactKeys(option, ["formatKey", "height", "label"]) &&
    typeof option.formatKey === "string" &&
    /^[a-f0-9]{32}$/.test(option.formatKey) &&
    Number.isInteger(option.height) &&
    option.height > 0 &&
    option.height <= 8640 &&
    option.label === `${option.height}p`
  );
}

function isAudioOption(option) {
  return (
    hasExactKeys(option, ["formatKey", "label"]) &&
    typeof option.formatKey === "string" &&
    /^[a-f0-9]{32}$/.test(option.formatKey) &&
    option.label === "MP3"
  );
}

export function validateAnalysisResponse(payload) {
  const validTopLevel =
    hasExactKeys(payload, [
      "analysisId",
      "title",
      "thumbnail",
      "duration",
      "platform",
      "videoOptions",
      "audioOptions",
      "expiresAt",
    ]) &&
    typeof payload.analysisId === "string" &&
    /^[a-f0-9]{64}$/.test(payload.analysisId) &&
    typeof payload.title === "string" &&
    payload.title.trim().length > 0 &&
    payload.title.length <= 300 &&
    isSafeThumbnail(payload.thumbnail, payload.platform) &&
    (payload.duration === null ||
      (typeof payload.duration === "number" &&
        Number.isFinite(payload.duration) &&
        payload.duration > 0 &&
        payload.duration <= 2 * 60 * 60)) &&
    ["YouTube", "TikTok", "Instagram", "Facebook", "X"].includes(payload.platform) &&
    Array.isArray(payload.videoOptions) &&
    payload.videoOptions.every(isVideoOption) &&
    Array.isArray(payload.audioOptions) &&
    payload.audioOptions.every(isAudioOption) &&
    payload.videoOptions.length + payload.audioOptions.length > 0 &&
    Number.isFinite(payload.expiresAt) &&
    payload.expiresAt > Date.now();

  if (validTopLevel) {
    const formatKeys = [
      ...payload.videoOptions.map((option) => option.formatKey),
      ...payload.audioOptions.map((option) => option.formatKey),
    ];
    if (new Set(formatKeys).size === formatKeys.length) {
      return payload;
    }
  }

  throw new MediaApiError(
    {
      code: "INVALID_RESPONSE",
      message: "The media service returned invalid analysis data.",
    },
    200
  );
}

export function validateJobResponse(payload) {
  const statuses = ["queued", "processing", "cancelling", "completed", "failed", "cancelled"];
  const stages = ["queued", "downloading", "converting", "validating", "completed", "failed", "cancelling", "cancelled"];
  const valid =
    hasExactKeys(payload, ["jobId", "statusUrl", "status", "stage", "progress", "outputs", "error"]) &&
    typeof payload.jobId === "string" &&
    /^[a-f0-9]{64}$/.test(payload.jobId) &&
    payload.statusUrl === `/api/media/jobs/${payload.jobId}` &&
    statuses.includes(payload.status) &&
    stages.includes(payload.stage) &&
    (payload.progress === null ||
      (typeof payload.progress === "number" &&
        Number.isFinite(payload.progress) &&
        payload.progress >= 0 &&
        payload.progress <= 100)) &&
    payload.outputs !== null &&
    typeof payload.outputs === "object" &&
    !Array.isArray(payload.outputs) &&
    Object.keys(payload.outputs).length > 0 &&
    Object.keys(payload.outputs).every((format) => ["video", "mp3"].includes(format)) &&
    Object.values(payload.outputs).every((output) => {
      if (!output || typeof output !== "object" || Array.isArray(output)) {
        return false;
      }
      if (output.status === "ready") {
        return (
          hasExactKeys(output, ["status", "downloadUrl"]) &&
          typeof output.downloadUrl === "string"
        );
      }
      return (
        hasExactKeys(output, ["status"]) &&
        ["pending", "failed", "cancelled"].includes(output.status)
      );
    }) &&
    (payload.error === null ||
      (hasExactKeys(payload.error, ["code", "message"]) &&
        typeof payload.error.code === "string" &&
        typeof payload.error.message === "string"));

  if (!valid) {
    throw new MediaApiError({
      code: "INVALID_RESPONSE",
      message: "The media service returned invalid job data.",
    });
  }
  const outputs = Object.fromEntries(
    Object.entries(payload.outputs).map(([format, output]) => [
      format,
      output.status === "ready"
        ? { ...output, downloadUrl: resolveDownloadUrl(output.downloadUrl) }
        : output,
    ])
  );
  return { ...payload, outputs };
}

export async function analyzeMedia(url, signal) {
  if (typeof url !== "string" || !url.trim()) {
    throw new MediaApiError(
      { code: "INVALID_REQUEST", message: "Provide a video URL." },
      null
    );
  }
  const payload = await requestJson("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: url.trim() }),
    signal,
  });
  return validateAnalysisResponse(payload);
}

export async function createMediaJob(analysisId, mode, formatKey, signal) {
  if (
    typeof analysisId !== "string" ||
    !/^[a-f0-9]{64}$/.test(analysisId) ||
    typeof formatKey !== "string" ||
    !/^[a-f0-9]{32}$/.test(formatKey) ||
    (mode !== "video" && mode !== "audio")
  ) {
    throw new MediaApiError(
      { code: "INVALID_REQUEST", message: "Select one analyzed video or audio format." },
      null
    );
  }

  return validateJobResponse(await requestJson("/api/media/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ analysisId, mode, formatKey }),
    signal,
  }));
}

export async function getMediaJob(jobIdOrStatusUrl, signal) {
  if (typeof jobIdOrStatusUrl !== "string" || !jobIdOrStatusUrl) {
    throw new MediaApiError(
      { code: "INVALID_REQUEST", message: "A media job identifier is required." },
      null
    );
  }

  const jobId = jobIdOrStatusUrl.match(/^[a-f0-9]{64}$/)
    ? jobIdOrStatusUrl
    : jobIdOrStatusUrl.match(/^\/api\/media\/jobs\/([a-f0-9]{64})$/)?.[1];
  if (!jobId) {
    throw new MediaApiError({
      code: "INVALID_REQUEST",
      message: "The media job identifier is invalid.",
    });
  }

  return validateJobResponse(await requestJson(`/api/media/jobs/${jobId}`, { method: "GET", signal }));
}

export async function cancelMediaJob(jobId, signal) {
  if (typeof jobId !== "string" || !/^[a-f0-9]{64}$/.test(jobId)) {
    throw new MediaApiError({
      code: "INVALID_REQUEST",
      message: "The media job identifier is invalid.",
    });
  }
  return validateJobResponse(
    await requestJson(`/api/media/jobs/${jobId}`, { method: "DELETE", signal })
  );
}

export const fetchMediaJob = getMediaJob;

export default {
  analyzeMedia,
  createMediaJob,
  cancelMediaJob,
  getMediaJob,
  fetchMediaJob,
  validateAnalysisResponse,
  validateJobResponse,
  resolveDownloadUrl,
  MediaApiError,
};
