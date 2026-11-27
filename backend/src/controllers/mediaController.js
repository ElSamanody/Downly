const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const workerClient = require("../services/workerClient");
const { MediaError } = require("../utils/mediaErrors");

function statusFor(error) {
  if (error.code === "ANALYSIS_NOT_FOUND" || error.code === "JOB_NOT_FOUND") {
    return 404;
  }
  if (error.code === "ANALYSIS_EXPIRED") {
    return 410;
  }
  if (error.code === "QUEUE_FULL") {
    return 429;
  }
  if (error.code === "OUTPUT_NOT_READY") {
    return 409;
  }
  if (error.code === "WORKER_UNAVAILABLE") {
    return 503;
  }
  if (error.code === "WORKER_INVALID_RESPONSE") {
    return 502;
  }
  if (error.code === "OUTPUT_TOO_LARGE" || error.code === "WORKSPACE_LIMIT") {
    return 413;
  }
  if (error.code === "DOWNLOAD_TIMEOUT" || error.code === "PROCESSING_TIMEOUT") {
    return 504;
  }
  if (error.code === "YOUTUBE_DOWNLOAD_FAILED") {
    return 502;
  }
  return 400;
}

async function createJob(req, res, next) {
  const controller = new AbortController();
  res.once("close", () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  });
  try {
    const selection = req.mediaJobInput;
    const result = await workerClient.createJob(
      selection.analysisId,
      selection.mode,
      selection.formatKey,
      controller.signal
    );
    if (!result || !result.job) {
      return res.status(502).json({
        success: false,
        error: { code: "WORKER_INVALID_RESPONSE", message: "The local media worker returned invalid job data." },
      });
    }
    return res.status(202).json(result.job);
  } catch (error) {
    if (error && error.name === "AbortError") {
      return undefined;
    }
    if (!(error instanceof MediaError)) {
      return next(error);
    }
    return res.status(statusFor(error)).json({
      success: false,
      error: { code: error.code, message: error.message },
    });
  }
}

async function readJob(req, res, next) {
  try {
    const result = await workerClient.getJob(req.params.jobId);
    return res.status(200).json(result.job);
  } catch (error) {
    if (!(error instanceof MediaError)) {
      return next(error);
    }
    return res.status(statusFor(error)).json({
      success: false,
      error: { code: error.code, message: error.message },
    });
  }
}

async function cancelJob(req, res, next) {
  try {
    const result = await workerClient.cancelJob(req.params.jobId);
    return res.status(200).json(result.job);
  } catch (error) {
    if (!(error instanceof MediaError)) {
      return next(error);
    }
    return res.status(statusFor(error)).json({
      success: false,
      error: { code: error.code, message: error.message },
    });
  }
}

async function downloadOutput(req, res) {
  const { format } = req.query;
  const controller = new AbortController();
  res.once("close", () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  });
  try {
    const response = await workerClient.getDownloadResponse(
      req.params.jobId,
      format,
      controller.signal
    );
    if (!response.ok) {
      let payload;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      const code = payload && payload.error && payload.error.code;
      const message = payload && payload.error && payload.error.message;
      const error = new MediaError(
        code || "OUTPUT_UNAVAILABLE",
        message || "The requested output is not available."
      );
      return res.status(statusFor(error)).json({
        success: false,
        error: { code: error.code, message: error.message },
      });
    }

    res.status(200);
    for (const header of ["content-length", "content-type", "content-disposition", "x-content-type-options"]) {
      const value = response.headers.get(header);
      if (value) {
        res.setHeader(header, value);
      }
    }
    if (!response.body) {
      return res.status(502).json({
        success: false,
        error: { code: "WORKER_INVALID_RESPONSE", message: "The local media worker returned an empty output." },
      });
    }
    await pipeline(Readable.fromWeb(response.body), res);
    return undefined;
  } catch (error) {
    if (error && error.name === "AbortError") {
      return undefined;
    }
    if (res.headersSent) {
      res.destroy();
      return undefined;
    }
    if (error instanceof MediaError) {
      return res.status(statusFor(error)).json({
        success: false,
        error: { code: error.code, message: error.message },
      });
    }
    return res.status(500).json({
      success: false,
      error: { code: "OUTPUT_UNAVAILABLE", message: "The output is temporarily unavailable." },
    });
  }
}

module.exports = { cancelJob, createJob, downloadOutput, readJob };
