const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createDownloadDisposition,
  sanitizeDownloadFilename,
} = require("../src/utils/safeFilename");

test("preserves Arabic titles and the actual extension", () => {
  assert.equal(sanitizeDownloadFilename("رحلة جميلة", ".webm"), "رحلة جميلة.webm");
});

test("replaces invalid characters and removes path traversal separators", () => {
  const filename = sanitizeDownloadFilename("../bad/name\\with:chars?", ".mkv");
  assert.equal(filename, "_bad_name_with_chars_.mkv");
  assert.equal(/[<>:"/\\|?*\u0000-\u001f]/.test(filename), false);
  assert.equal(filename.endsWith(".mkv"), true);
  assert.equal(sanitizeDownloadFilename("name. ", ".mp4"), "name.mp4");
});

test("prefixes reserved Windows device names", () => {
  assert.equal(sanitizeDownloadFilename("CON", ".mp4"), "_CON.mp4");
  assert.equal(sanitizeDownloadFilename("lpt9.archive", ".m4a"), "_lpt9.archive.m4a");
  assert.equal(sanitizeDownloadFilename("CONIN$", ".webm"), "_CONIN$.webm");
});

test("truncates long Unicode titles within the filename byte limit", () => {
  const filename = sanitizeDownloadFilename("م".repeat(400), ".webm");
  assert.equal(filename.endsWith(".webm"), true);
  assert(Buffer.byteLength(filename, "utf8") <= 240);
});

test("uses a safe fallback for missing or fully sanitized titles", () => {
  assert.equal(sanitizeDownloadFilename(undefined, ".mp4"), "downly-video.mp4");
  assert.equal(sanitizeDownloadFilename("////", ".opus"), "downly-video.opus");
});

test("encodes Unicode titles safely for Content-Disposition", () => {
  const disposition = createDownloadDisposition("عنوان الفيديو", ".webm");
  assert.equal(disposition, 'attachment; filename="_____ _______.webm"; filename*=UTF-8\'\'%D8%B9%D9%86%D9%88%D8%A7%D9%86%20%D8%A7%D9%84%D9%81%D9%8A%D8%AF%D9%8A%D9%88.webm');
  assert.equal(/[\r\n]/.test(disposition), false);
});
