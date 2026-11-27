const { MediaError } = require("../utils/mediaErrors");
const { parsePort, requireWorkerToken } = require("../utils/localConfig");

function workerOrigin(env = process.env) {
  const port = parsePort(env.WORKER_PORT, "WORKER_PORT", 5001);
  return `http://127.0.0.1:${port}`;
}

function workerHeaders(env = process.env, json = false) {
  const token = requireWorkerToken(env.WORKER_AUTH_TOKEN);
  const headers = { "x-downly-worker-token": token };
  if (json) {
    headers["content-type"] = "application/json";
  }
  return headers;
}

async function requestJson(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 60_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  try {
    const response = await fetch(`${workerOrigin(options.env)}${path}`, {
      method: options.method || "GET",
      headers: {
        ...workerHeaders(options.env, options.body !== undefined),
        ...(options.headers || {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal,
    });
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new MediaError("WORKER_INVALID_RESPONSE", "The local media worker returned an invalid response.");
    }
    if (!response.ok) {
      throw new MediaError(
        payload && payload.error && payload.error.code
          ? payload.error.code
          : "WORKER_REQUEST_FAILED",
        payload && payload.error && payload.error.message
          ? payload.error.message
          : "The local media worker could not complete the request."
      );
    }
    return payload;
  } catch (error) {
    if (error instanceof MediaError) {
      throw error;
    }
    if (error && error.name === "AbortError") {
      throw error;
    }
    throw new MediaError("WORKER_UNAVAILABLE", "The local media worker is unavailable.");
  } finally {
    clearTimeout(timeout);
  }
}

function pathForJob(jobId) {
  if (typeof jobId !== "string" || !/^[a-f0-9]{64}$/.test(jobId)) {
    throw new MediaError("INVALID_JOB_ID", "The media job identifier is invalid.");
  }
  return `/internal/jobs/${jobId}`;
}

function analyze(url, signal) {
  return requestJson("/internal/analyze", {
    method: "POST",
    body: { url },
    signal,
  });
}

function createJob(analysisId, mode, formatKey, signal) {
  return requestJson("/internal/jobs", {
    method: "POST",
    body: { analysisId, mode, formatKey },
    signal,
  });
}

function getJob(jobId, signal) {
  return requestJson(pathForJob(jobId), { signal });
}

function cancelJob(jobId, signal) {
  return requestJson(pathForJob(jobId), { method: "DELETE", signal });
}

async function getDownloadResponse(jobId, format, signal) {
  if (!["video", "mp3"].includes(format)) {
    throw new MediaError("INVALID_FORMAT", "The selected format is invalid.");
  }
  try {
    return await fetch(
      `${workerOrigin()}${pathForJob(jobId)}/download?format=${encodeURIComponent(format)}`,
      {
        headers: workerHeaders(),
        signal,
      }
    );
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw error;
    }
    throw new MediaError("WORKER_UNAVAILABLE", "The local media worker is unavailable.");
  }
}

module.exports = {
  analyze,
  cancelJob,
  createJob,
  getDownloadResponse,
  getJob,
  requestJson,
};
