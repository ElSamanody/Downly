
const express = require("express");
const router = express.Router();

const { validateMediaUrl } = require("../utils/platformUrl");
const { MediaError } = require("../utils/mediaErrors");
const workerClient = require("../services/workerClient");

function statusFor(error) {
  if (error.code === "ANALYSIS_CAPACITY" || error.code === "QUEUE_FULL") {
    return 429;
  }
  if (error.code === "WORKER_UNAVAILABLE") {
    return 503;
  }
  if (error.code === "ANALYSIS_TIMEOUT") {
    return 504;
  }
  if (error.code === "YOUTUBE_ANALYSIS_FAILED") {
    return 502;
  }
  if (error.code === "WORKER_INVALID_RESPONSE") {
    return 502;
  }
  if (
    error.code === "INVALID_ANALYSIS" ||
    error.code === "DURATION_UNAVAILABLE" ||
    error.code === "NO_SUPPORTED_FORMATS"
  ) {
    return 422;
  }
  return 400;
}

router.post("/", async (req, res, next) => {
  const body = req.body;
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    typeof body.url !== "string"
  ) {
    return res.status(400).json({
      success: false,
      error: { code: "INVALID_REQUEST", message: "Provide a video URL." },
    });
  }

  let validated;
  try {
    validated = validateMediaUrl(body.url.trim());
  } catch (error) {
    if (!(error instanceof MediaError)) {
      return next(error);
    }
    return res.status(400).json({
      success: false,
      error: {
        code: error.code || "INVALID_URL",
        message: error.message,
      },
    });
  }

  const controller = new AbortController();
  res.once("close", () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  });
  try {
    const result = await workerClient.analyze(validated.url, controller.signal);
    if (!result || !result.analysis) {
      return res.status(502).json({
        success: false,
        error: { code: "WORKER_INVALID_RESPONSE", message: "The local media worker returned invalid analysis data." },
      });
    }
    return res.status(200).json(result.analysis);
  } catch (error) {
    if (!(error instanceof MediaError)) {
      return next(error);
    }
    return res.status(statusFor(error)).json({
      success: false,
      error: { code: error.code, message: error.message },
    });
  }
});

module.exports = router;
