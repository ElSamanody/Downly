const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { cancelJob, createJob, downloadOutput, readJob } = require("../controllers/mediaController");
const { validateMediaJobRequest } = require("../middleware/mediaValidation");

const router = express.Router();
const mediaJobLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many media jobs. Please try again later.",
  },
});

router.post("/", mediaJobLimiter, validateMediaJobRequest, createJob);
router.delete("/:jobId", cancelJob);
router.get("/:jobId", readJob);
router.get("/:jobId/download", downloadOutput);

module.exports = router;
