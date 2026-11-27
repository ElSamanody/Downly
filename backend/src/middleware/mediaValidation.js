function validateMediaJobRequest(req, res, next) {
  const body = req.body;
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 3 ||
    !Object.prototype.hasOwnProperty.call(body, "analysisId") ||
    !Object.prototype.hasOwnProperty.call(body, "mode") ||
    !Object.prototype.hasOwnProperty.call(body, "formatKey") ||
    typeof body.analysisId !== "string" ||
    !/^[a-f0-9]{64}$/.test(body.analysisId) ||
    (body.mode !== "video" && body.mode !== "audio") ||
    typeof body.formatKey !== "string" ||
    !/^[a-f0-9]{32}$/.test(body.formatKey)
  ) {
    return res.status(400).json({
      success: false,
      error: {
        code: "INVALID_REQUEST",
        message: "Provide an analysisId, mode, and formatKey.",
      },
    });
  }

  req.mediaJobInput = {
    analysisId: body.analysisId,
    mode: body.mode,
    formatKey: body.formatKey,
  };
  return next();
}

module.exports = { validateMediaJobRequest };
