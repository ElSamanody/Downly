
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const { rateLimit } = require("express-rate-limit");

const analyzeRoutes = require("./routes/analyzeRoutes");
const mediaRoutes = require("./routes/mediaRoutes");
const { resolveFrontendOrigin } = require("./utils/corsOrigin");
const { parsePort, requireWorkerToken, resolveApiHost } = require("./utils/localConfig");

const app = express();
app.set("trust proxy", 1);
const FRONTEND_ORIGIN = resolveFrontendOrigin();

// CORS configuration
app.use(
  cors({
    origin: FRONTEND_ORIGIN,
  })
);

// Request body limit
app.use(express.json({ limit: "10kb" }));

// Rate limiter for analyze endpoint
const analyzeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests. Please try again later.",
  },
});

// Health check
app.get("/api/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Downly API is running",
  });
});

// Analyze endpoint with rate limiting
app.use("/api/analyze", analyzeLimiter, analyzeRoutes);
app.use("/api/media/jobs", mediaRoutes);

function startServer() {
  const port = parsePort(process.env.PORT, "PORT", 5000);
  const host = resolveApiHost();
  requireWorkerToken(process.env.WORKER_AUTH_TOKEN);
  return app.listen(port, host, () => {
    console.log(`Downly API is running on http://${host}:${port}`);
  });
}

if (require.main === module) {
  startServer();
}

module.exports = app;
module.exports.startServer = startServer;
