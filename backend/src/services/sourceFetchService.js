  const fs = require("node:fs");
  const http = require("node:http");
  const https = require("node:https");
  const net = require("node:net");
  const { Transform } = require("node:stream");
  const { pipeline } = require("node:stream/promises");
  const { MediaError } = require("../utils/mediaErrors");
  const { validateAndResolve } = require("../utils/safeUrl");

  const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;
  const MAX_REDIRECTS = 5;
  const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
  const SOCKET_TIMEOUT_MS = 30 * 1000;
  const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

  function isHtmlPrefix(buffer) {
    let text = buffer.toString("utf8").replace(/^\uFEFF/, "").trimStart();
    while (text.startsWith("<!--") || /^<\?xml(?:\s|\?)/i.test(text)) {
      if (text.startsWith("<!--")) {
        const end = text.indexOf("-->");
        if (end < 0) {
          return false;
        }
        text = text.slice(end + 3).trimStart();
      } else {
        const end = text.indexOf("?>");
        if (end < 0) {
          return false;
        }
        text = text.slice(end + 2).trimStart();
      }
    }
    return /^(?:<!doctype\s+html|<html\b|<head\b|<body\b)/i.test(text);
  }

  function logCleanupFailure() {
    try {
      console.error("Partial media download cleanup failed.");
      return true;
    } catch {
      return false;
    }
  }

  async function resolveBeforeDeadline(resolveUrl, input, deadline) {
    const remainingTime = deadline - Date.now();
    if (remainingTime <= 0) {
      throw new MediaError("DOWNLOAD_TIMEOUT", "The media download timed out.");
    }

    let resolutionTimer;
    try {
      const target = await Promise.race([
        Promise.resolve().then(() => resolveUrl(input)),
        new Promise((_, reject) => {
          resolutionTimer = setTimeout(
            () => reject(new MediaError("DOWNLOAD_TIMEOUT", "The media download timed out.")),
            remainingTime
          );
        }),
      ]);
      if (deadline <= Date.now()) {
        throw new MediaError("DOWNLOAD_TIMEOUT", "The media download timed out.");
      }
      return target;
    } finally {
      clearTimeout(resolutionTimer);
    }
  }

  function requestToFile(target, destination, onProgress, deadline, limits, destinationOwnership) {
    return new Promise((resolve, reject) => {
      const remainingTime = deadline - Date.now();
      if (remainingTime <= 0) {
        reject(new MediaError("DOWNLOAD_TIMEOUT", "The media download timed out."));
        return;
      }

      const transport = target.url.protocol === "https:" ? https : http;
      let request;
      let activeResponse = null;
      let bodyPipeline = null;
      let settled = false;
      let overallTimer;

      const finish = (error, result) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(overallTimer);
        if (error) {
          reject(error);
        } else {
          resolve(result);
        }
      };

      const pinLookup = (_hostname, options, callback) => {
        const pinned = { address: target.address, family: target.family };
        if (options && options.all) {
          callback(null, [pinned]);
        } else {
          callback(null, pinned.address, pinned.family);
        }
      };

      try {
        request = transport.request(
          {
            protocol: target.url.protocol,
            hostname: target.hostname,
            port: target.url.port || undefined,
            path: `${target.url.pathname}${target.url.search}`,
            method: "GET",
            headers: {
              Accept: "video/*,audio/*,application/octet-stream;q=0.9,*/*;q=0.1",
              "Accept-Encoding": "identity",
              "User-Agent": "Downly/1.0",
            },
            lookup: pinLookup,
            servername:
              target.url.protocol === "https:" && !net.isIP(target.hostname)
                ? target.hostname
                : undefined,
            rejectUnauthorized: true,
            agent: false,
          },
          (response) => {
            if (settled) {
              response.destroy();
              return;
            }
            const status = response.statusCode || 0;
            if (REDIRECT_STATUSES.has(status)) {
              const location = response.headers.location;
              response.destroy();
              if (!location) {
                finish(new MediaError("DOWNLOAD_FAILED", "The media source could not be downloaded."));
              } else {
                finish(null, { redirect: location });
              }
              return;
            }

            if (status !== 200) {
              response.destroy();
              finish(new MediaError("DOWNLOAD_FAILED", "The media source could not be downloaded."));
              return;
            }

            const contentType = String(response.headers["content-type"] || "").toLowerCase();
            if (contentType.includes("text/html")) {
              response.destroy();
              finish(new MediaError("HTML_SOURCE", "The URL returned a web page, not a media file."));
              return;
            }

            const contentEncoding = String(response.headers["content-encoding"] || "identity")
              .toLowerCase()
              .trim();
            if (contentEncoding !== "identity") {
              response.destroy();
              finish(new MediaError("DOWNLOAD_FAILED", "The media source used an unsupported encoding."));
              return;
            }

            const contentLengthHeader = response.headers["content-length"];
            const contentLength =
              typeof contentLengthHeader === "string" && /^\d+$/.test(contentLengthHeader)
                ? Number(contentLengthHeader)
                : null;
            if (contentLength !== null && contentLength > limits.maxBytes) {
              response.destroy();
              finish(new MediaError("FILE_TOO_LARGE", "The media file exceeds the 500 MB limit."));
              return;
            }

            let receivedBytes = 0;
            activeResponse = response;
            let prefix = Buffer.alloc(0);
            const meter = new Transform({
              transform(chunk, _encoding, callback) {
                receivedBytes += chunk.length;
                if (receivedBytes > limits.maxBytes) {
                  callback(new MediaError("FILE_TOO_LARGE", "The media file exceeds the 500 MB limit."));
                  return;
                }
                if (prefix.length < 512) {
                  prefix = Buffer.concat([prefix, chunk.subarray(0, 512 - prefix.length)]);
                }
                try {
                  onProgress(receivedBytes, contentLength);
                } catch {
                  callback(
                    new MediaError("PROGRESS_CALLBACK_FAILED", "Download progress reporting failed.")
                  );
                  return;
                }
                callback(null, chunk);
              },
              flush(callback) {
                if (isHtmlPrefix(prefix)) {
                  callback(new MediaError("HTML_SOURCE", "The URL returned a web page, not a media file."));
                  return;
                }
                callback();
              },
            });

            let output;
            try {
              output = fs.createWriteStream(destination, { flags: "wx", mode: 0o600 });
            } catch {
              response.destroy();
              finish(new MediaError("DOWNLOAD_FAILED", "The media source could not be downloaded."));
              return;
            }
            output.once("open", () => {
              destinationOwnership.created = true;
            });
            bodyPipeline = pipeline(response, meter, output).then(
              () => finish(null, { sizeBytes: receivedBytes }),
              (error) => {
                if (error instanceof MediaError) {
                  finish(error);
                } else {
                  finish(new MediaError("DOWNLOAD_FAILED", "The media source could not be downloaded."));
                }
              }
            );
          }
        );
      } catch {
        finish(new MediaError("DOWNLOAD_FAILED", "The media source could not be downloaded."));
        return;
      }

      request.setTimeout(limits.socketTimeoutMs, () => {
        request.destroy(new MediaError("DOWNLOAD_TIMEOUT", "The media download timed out."));
      });
      overallTimer = setTimeout(() => {
        request.destroy(new MediaError("DOWNLOAD_TIMEOUT", "The media download timed out."));
      }, remainingTime);
      request.once("error", (error) => {
        if (activeResponse && bodyPipeline) {
          activeResponse.destroy(error);
          return;
        }
        if (error instanceof MediaError) {
          finish(error);
        } else {
          finish(new MediaError("DOWNLOAD_FAILED", "The media source could not be downloaded."));
        }
      });
      request.end();
    });
  }

  async function fetchDirectMedia(inputUrl, destination, onProgress = () => {}, options = {}) {
    let currentUrl = inputUrl;
    const maxRedirects =
      options.maxRedirects === undefined ? MAX_REDIRECTS : options.maxRedirects;
    const deadline =
      Date.now() +
      (options.downloadTimeoutMs === undefined ? DOWNLOAD_TIMEOUT_MS : options.downloadTimeoutMs);
    const limits = {
      maxBytes:
        options.maxBytes === undefined ? MAX_DOWNLOAD_BYTES : options.maxBytes,
      socketTimeoutMs:
        options.socketTimeoutMs === undefined ? SOCKET_TIMEOUT_MS : options.socketTimeoutMs,
    };
    const resolveUrl = options.resolveUrl || validateAndResolve;
    const destinationOwnership = { created: false };

    try {
      for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
        const target = await resolveBeforeDeadline(resolveUrl, currentUrl, deadline);
        const result = await requestToFile(
          target,
          destination,
          onProgress,
          deadline,
          limits,
          destinationOwnership
        );
        if (!result.redirect) {
          return result;
        }
        if (redirects === maxRedirects) {
          throw new MediaError("TOO_MANY_REDIRECTS", "The media source redirected too many times.");
        }

        try {
          currentUrl = new URL(result.redirect, target.url).toString();
        } catch {
          throw new MediaError("DOWNLOAD_FAILED", "The media source could not be downloaded.");
        }
      }
    } catch (error) {
      if (destinationOwnership.created) {
        try {
          await fs.promises.rm(destination, { force: true });
        } catch {
          logCleanupFailure();
        }
      }
      throw error;
    }

    throw new MediaError("DOWNLOAD_FAILED", "The media source could not be downloaded.");
  }

  module.exports = { fetchDirectMedia };
