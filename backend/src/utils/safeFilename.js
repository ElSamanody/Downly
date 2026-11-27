const ALLOWED_EXTENSIONS = new Set([
  ".mp4",
  ".m4a",
  ".webm",
  ".mkv",
  ".mov",
  ".3gp",
  ".mp3",
  ".opus",
]);
const MAX_FILENAME_BYTES = 240;
const FALLBACK_TITLE = "downly-video";
const WINDOWS_RESERVED_NAME =
  /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i;

function truncateUtf8(value, maxBytes) {
  let result = "";
  let byteLength = 0;
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (byteLength + characterBytes > maxBytes) {
      break;
    }
    result += character;
    byteLength += characterBytes;
  }
  return result;
}

function sanitizeDownloadFilename(title, extension) {
  if (typeof extension !== "string" || !ALLOWED_EXTENSIONS.has(extension.toLowerCase())) {
    throw new TypeError("A validated media extension is required.");
  }

  const safeExtension = extension;
  let safeTitle =
    typeof title === "string"
      ? title
          .normalize("NFC")
          .replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/g, "_")
          .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
          .replace(/^\.+/, "")
          .trim()
          .replace(/[ .]+$/g, "")
      : "";

  if (!safeTitle || /^[._\s]+$/.test(safeTitle)) {
    safeTitle = FALLBACK_TITLE;
  }

  const reservedName = safeTitle.split(".", 1)[0].trim();
  if (WINDOWS_RESERVED_NAME.test(reservedName)) {
    safeTitle = `_${safeTitle}`;
  }

  const titleLimit = MAX_FILENAME_BYTES - Buffer.byteLength(safeExtension, "utf8");
  safeTitle = truncateUtf8(safeTitle, titleLimit).replace(/[ .]+$/g, "");
  if (!safeTitle) {
    safeTitle = FALLBACK_TITLE;
  }
  return `${safeTitle}${safeExtension}`;
}

function createDownloadDisposition(title, extension) {
  const filename = sanitizeDownloadFilename(title, extension);
  const asciiFallback = filename.replace(/[^\x20-\x7e"\\;]/g, "_").replace(/["\\;]/g, "_");
  const encodedFilename = encodeURIComponent(filename).replace(/['()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedFilename}`;
}

module.exports = {
  createDownloadDisposition,
  sanitizeDownloadFilename,
};
