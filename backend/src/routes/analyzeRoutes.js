
const express = require("express");
const router = express.Router();

const { analyzeUrl } = require("../services/analyzeService");

router.post("/", (req, res) => {
  const { url } = req.body;

  if (!url || typeof url !== "string") {
    return res.status(400).json({
      success: false,
      message: "Please provide a valid URL",
    });
  }

  const result = analyzeUrl(url.trim());

  if (!result.valid) {
    return res.status(400).json({
      success: false,
      ...result,
    });
  }

  return res.status(200).json({
    success: true,
    ...result,
  });
});

module.exports = router;
