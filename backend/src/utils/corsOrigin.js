const DEFAULT_FRONTEND_ORIGIN = "http://127.0.0.1:5173";

function resolveFrontendOrigin(value = process.env.FRONTEND_ORIGIN) {
  const origin = value || DEFAULT_FRONTEND_ORIGIN;
  let parsed;

  try {
    parsed = new URL(origin);
  } catch {
    throw new Error("FRONTEND_ORIGIN must be a valid HTTP or HTTPS origin.");
  }

  if (
    origin === "*" ||
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.origin !== origin ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error("FRONTEND_ORIGIN must be a single HTTP or HTTPS origin, not a wildcard.");
  }

  return origin;
}

module.exports = { DEFAULT_FRONTEND_ORIGIN, resolveFrontendOrigin };
