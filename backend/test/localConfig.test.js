const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {
  loadWorkerConfig,
  requireWorkerToken,
  resolveApiHost,
  resolveConfiguredExecutable,
  resolveConfiguredLocation,
} = require("../src/utils/localConfig");

test("defaults API binding to loopback and guards non-loopback configuration", () => {
  assert.equal(resolveApiHost({}), "127.0.0.1");
  assert.equal(resolveApiHost({ API_HOST: "localhost" }), "localhost");
  assert.throws(() => resolveApiHost({ API_HOST: "0.0.0.0" }), /requires explicit worker isolation/);
  assert.equal(
    resolveApiHost({
      API_HOST: "0.0.0.0",
      ALLOW_NON_LOOPBACK: "true",
      PRODUCTION_WORKER_ISOLATED: "true",
      OUTBOUND_NETWORK_POLICY_DECLARED: "true",
    }),
    "0.0.0.0"
  );
});

test("requires a strong internal token and fixed executable settings", () => {
  assert.equal(requireWorkerToken("a".repeat(64)), "a".repeat(64));
  assert.throws(() => requireWorkerToken("short"), /32 random bytes/);
  assert.equal(resolveConfiguredExecutable("yt-dlp.exe", "ignored", "YTDLP_PATH"), "yt-dlp.exe");
  assert.throws(
    () => resolveConfiguredExecutable("yt-dlp.exe --proxy", "ignored", "YTDLP_PATH"),
    /absolute path or a fixed executable name/
  );
});

test("keeps yt-dlp FFmpeg location optional and validates configured paths", () => {
  const token = "a".repeat(64);
  assert.equal(loadWorkerConfig({ WORKER_AUTH_TOKEN: token }).ffmpegLocation, null);

  const location = path.join(path.parse(process.execPath).root, "Program Files", "ffmpeg", "bin");
  assert.equal(
    loadWorkerConfig({ WORKER_AUTH_TOKEN: token, FFMPEG_LOCATION: location }).ffmpegLocation,
    location
  );
  assert.equal(resolveConfiguredLocation("", "FFMPEG_LOCATION"), null);
  assert.throws(
    () => resolveConfiguredLocation("ffmpeg.exe", "FFMPEG_LOCATION"),
    /must be an absolute path/
  );
  assert.throws(
    () => resolveConfiguredLocation("--help", "FFMPEG_LOCATION"),
    /must be an absolute path/
  );
  assert.throws(
    () => resolveConfiguredLocation(`${location}\0--help`, "FFMPEG_LOCATION"),
    /must be an absolute path/
  );
});

test("rejects workspace limits that cannot bound all retained jobs", () => {
  assert.throws(
    () =>
      loadWorkerConfig({
        WORKER_AUTH_TOKEN: "a".repeat(64),
        MAX_OUTPUT_BYTES: "100",
        MAX_DOWNLOAD_BYTES: "100",
        MAX_WORKSPACE_BYTES: "1000",
        MAX_AGGREGATE_WORKSPACE_BYTES: "3999",
        MAX_RETAINED_JOBS: "4",
        MAX_CONCURRENT_JOBS: "2",
      }),
    /limits are inconsistent/
  );
});
