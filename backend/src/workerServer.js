const crypto = require("node:crypto");
const express = require("express");
const fs = require("node:fs");
const { pipeline } = require("node:stream/promises");
const { MediaError } = require("./utils/mediaErrors");
const { createDownloadDisposition } = require("./utils/safeFilename");
const { loadWorkerConfig, requireWorkerToken } = require("./utils/localConfig");
const { createMediaJobService } = require("./services/youtubeJobService");
const { validateMediaUrl } = require("./utils/platformUrl");

function isLoopback(address) {
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1"
  );
}

function errorStatus(code) {
  if (code === "ANALYSIS_NOT_FOUND" || code === "JOB_NOT_FOUND") {
    return 404;
  }
  if (code === "ANALYSIS_EXPIRED") {
    return 410;
  }
  if (code === "QUEUE_FULL") {
    return 429;
  }
  if (code === "OUTPUT_TOO_LARGE" || code === "WORKSPACE_LIMIT") {
    return 413;
  }
  if (code === "INVALID_ANALYSIS" || code === "DURATION_UNAVAILABLE" || code === "NO_SUPPORTED_FORMATS") {
    return 422;
  }
  if (code === "ANALYSIS_TIMEOUT" || code === "DOWNLOAD_TIMEOUT" || code === "PROCESSING_TIMEOUT") {
    return 504;
  }
  if (code === "OUTPUT_NOT_READY") {
    return 409;
  }
  if (code === "YOUTUBE_ANALYSIS_FAILED" || code === "YOUTUBE_DOWNLOAD_FAILED") {
    return 502;
  }
  return 400;
}

function exactObject(body, keys) {
  return (
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    Object.keys(body).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(body, key))
  );
}

function createWorkerApp(options = {}) {
  const config = options.config || loadWorkerConfig();
  const service = options.service || createMediaJobService({ config });
  const app = express();

  app.use(express.json({ limit: "16kb" }));
  app.use("/internal", (req, res, next) => {
    const remoteAddress = req.socket.remoteAddress;
    const supplied = req.get("x-downly-worker-token") || "";
    let authorized = false;
    if (isLoopback(remoteAddress) && /^[a-f0-9]{64}$/i.test(supplied)) {
      authorized = crypto.timingSafeEqual(
        Buffer.from(requireWorkerToken(supplied), "hex"),
        Buffer.from(config.workerToken, "hex")
      );
    }
    if (!authorized) {
      return res.status(403).json({
        success: false,
        error: { code: "WORKER_UNAUTHORIZED", message: "Worker authentication failed." },
      });
    }
    return next();
  });

  app.post("/internal/analyze", async (req, res, next) => {
    if (!exactObject(req.body, ["url"]) || typeof req.body.url !== "string") {
      return res.status(400).json({
        success: false,
        error: { code: "INVALID_REQUEST", message: "Provide a video URL." },
      });
    }
    const controller = new AbortController();
    res.once("close", () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });
    try {
      const validated = validateMediaUrl(req.body.url);
      return res.status(200).json({
        success: true,
        analysis: await service.analyze(validated.url, controller.signal),
      });
    } catch (error) {
      return next(error);
    }
  });

  app.post("/internal/jobs", async (req, res, next) => {
    if (!exactObject(req.body, ["analysisId", "mode", "formatKey"])) {
      return res.status(400).json({
        success: false,
        error: { code: "INVALID_REQUEST", message: "Provide an analysisId, mode, and formatKey." },
      });
    }
    const controller = new AbortController();
    res.once("close", () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });
    try {
      const job = await service.createJob(
        req.body.analysisId,
        req.body.mode,
        req.body.formatKey
      );
      if (controller.signal.aborted) {
        await service.cancelJob(job.jobId);
        return undefined;
      }
      return res.status(202).json({ success: true, job });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/internal/jobs/:jobId", async (req, res, next) => {
    try {
      const job = await service.getJob(req.params.jobId);
      if (!job) {
        return res.status(404).json({
          success: false,
          error: { code: "JOB_NOT_FOUND", message: "Media job not found." },
        });
      }
      return res.status(200).json({ success: true, job });
    } catch (error) {
      return next(error);
    }
  });

  app.delete("/internal/jobs/:jobId", async (req, res, next) => {
    try {
      const job = await service.cancelJob(req.params.jobId);
      if (!job) {
        return res.status(404).json({
          success: false,
          error: { code: "JOB_NOT_FOUND", message: "Media job not found." },
        });
      }
      return res.status(200).json({ success: true, job });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/internal/jobs/:jobId/download", async (req, res, next) => {
    let output;
    try {
      output = await service.acquireOutput(req.params.jobId, req.query.format);
      if (output.kind === "not_found") {
        return res.status(404).json({
          success: false,
          error: { code: "JOB_NOT_FOUND", message: "Media job not found." },
        });
      }
      if (output.kind !== "ready") {
        return res.status(409).json({
          success: false,
          error: { code: "OUTPUT_NOT_READY", message: "The requested output is not ready." },
        });
      }

      const stats = await fs.promises.stat(output.filePath);
      res.status(200).set({
        "Content-Length": stats.size,
        "Content-Type": contentType(output.extension),
        "Content-Disposition": createDownloadDisposition(output.title, output.extension),
        "X-Content-Type-Options": "nosniff",
      });
      const stream = fs.createReadStream(output.filePath);
      stream.once("close", output.release);
      res.once("close", () => {
        stream.destroy();
        output.release();
      });
      res.once("finish", output.release);
      await pipeline(stream, res);
      return undefined;
    } catch (error) {
      if (output && output.release) {
        output.release();
      }
      if (res.headersSent) {
        res.destroy();
        return undefined;
      }
      return next(error);
    }
  });

  app.use((error, _req, res, _next) => {
    if (error instanceof MediaError) {
      return res.status(errorStatus(error.code)).json({
        success: false,
        error: { code: error.code, message: error.message },
      });
    }
    console.error("Local worker request failed.");
    return res.status(500).json({
      success: false,
      error: { code: "WORKER_FAILED", message: "The local media worker failed." },
    });
  });
  return { app, service };
}

function contentType(extension) {
  if (extension === ".mp3") {
    return "audio/mpeg";
  }
  if (extension === ".m4a") {
    return "audio/mp4";
  }
  if (extension === ".webm") {
    return "video/webm";
  }
  if (extension === ".mkv") {
    return "video/x-matroska";
  }
  if (extension === ".mov") {
    return "video/quicktime";
  }
  if (extension === ".3gp") {
    return "video/3gpp";
  }
  if (extension === ".opus") {
    return "audio/opus";
  }
  return "video/mp4";
}

module.exports = { createWorkerApp, isLoopback };
