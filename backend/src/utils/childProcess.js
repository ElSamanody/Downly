const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const { Transform } = require("node:stream");
const path = require("node:path");
const { MediaError } = require("./mediaErrors");

const MAX_DIAGNOSTIC_STDERR_CHARS = 2000;

function safeErrorCode(value) {
  return typeof value === "string" && /^[A-Z0-9_]{1,64}$/.test(value) ? value : null;
}

function safeSyscall(value) {
  if (typeof value !== "string") {
    return null;
  }
  const [operation, target] = value.trim().split(/\s+/, 2);
  if (!operation || !/^[a-zA-Z_]{1,32}$/.test(operation)) {
    return null;
  }
  if (operation.toLowerCase() === "spawn" && target && /^[a-zA-Z0-9._+-]{1,64}$/.test(target)) {
    return `${operation} ${target}`;
  }
  return operation;
}

function sanitizeStderr(stderr, sensitivePaths) {
  let excerpt = stderr;
  for (const sensitivePath of sensitivePaths) {
    if (typeof sensitivePath !== "string" || sensitivePath.length === 0) {
      continue;
    }
    const variants = new Set([
      sensitivePath,
      sensitivePath.replace(/[\\/]/g, "\\"),
      sensitivePath.replace(/[\\/]/g, "/"),
    ]);
    for (const variant of variants) {
      const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      excerpt = excerpt.replace(new RegExp(escaped, "gi"), "[PATH]");
    }
  }
  excerpt = excerpt
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "[URL]")
    .replace(/(["'])(?:[a-zA-Z]:[\\/]|\/|\\\\)[^"'\r\n]*?\1/g, "[PATH]")
    .replace(
      /(^|[\s("'=<:])((?:[a-zA-Z]:[\\/]|\\\\[^\\/\s]+[\\/][^\\/\s]+[\\/]|\/)[^\r\n]*)/gm,
      "$1[PATH]"
    )
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");
  return excerpt.slice(0, MAX_DIAGNOSTIC_STDERR_CHARS);
}

function createDiagnostics(kind, stderr, sensitivePaths, options = {}) {
  const diagnostics = {
    kind,
    stderrExcerpt: sanitizeStderr(stderr, sensitivePaths),
  };
  const errorCode = safeErrorCode(options.error && options.error.code);
  const syscall = safeSyscall(options.error && options.error.syscall);
  if (errorCode) {
    diagnostics.errorCode = errorCode;
  }
  if (syscall) {
    diagnostics.syscall = syscall;
  }
  if (Object.prototype.hasOwnProperty.call(options, "exitCode")) {
    diagnostics.exitCode = Number.isInteger(options.exitCode) ? options.exitCode : null;
  }
  if (Object.prototype.hasOwnProperty.call(options, "signal")) {
    diagnostics.signal =
      typeof options.signal === "string" && /^SIG[A-Z0-9]+$/.test(options.signal)
        ? options.signal
        : null;
  }
  return diagnostics;
}

function processingError(code, message, diagnostics) {
  const error = new MediaError(code, message);
  error.diagnostics = diagnostics;
  return error;
}

function logCleanupFailure() {
  try {
    console.error("Partial media output cleanup failed.");
    return true;
  } catch {
    return false;
  }
}

function terminateProcessTree(child, options = {}) {
  const platform = options.platform || process.platform;
  const spawnImpl = options.spawnImpl || spawn;
  if (!child || typeof child.kill !== "function") {
    return Promise.resolve();
  }
  if (platform !== "win32" || !Number.isInteger(child.pid)) {
    child.kill("SIGKILL");
    return Promise.resolve();
  }

  const systemRoot = options.systemRoot || process.env.SystemRoot || "C:\\Windows";
  const taskkillPath = path.join(systemRoot, "System32", "taskkill.exe");
  return new Promise((resolve) => {
    let killer;
    try {
      killer = spawnImpl(taskkillPath, ["/PID", String(child.pid), "/T", "/F"], {
        shell: false,
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {
      child.kill("SIGKILL");
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) {
        return;
      }
      settled = true;
      child.kill("SIGKILL");
      resolve();
    };
    killer.once("error", finish);
    killer.once("close", finish);
  });
}

function runChildProcess(executable, args, options = {}) {
  const {
    timeoutMs,
    maxStdoutBytes = 2 * 1024 * 1024,
    maxStderrBytes = 64 * 1024,
    maxOutputBytes = Number.POSITIVE_INFINITY,
    onStdoutChunk,
    onStderrChunk,
    inputPath,
    outputPath,
    sensitivePaths: extraSensitivePaths = [],
    signal: abortSignal,
    env,
    spawnImpl = spawn,
    terminateImpl = terminateProcessTree,
  } = options;

  return new Promise((resolve, reject) => {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      reject(new MediaError("INVALID_PROCESS_OPTIONS", "A valid media process timeout is required."));
      return;
    }
    if (abortSignal && abortSignal.aborted) {
      reject(new MediaError("PROCESSING_CANCELLED", "The media job was cancelled."));
      return;
    }

    let child;
    let timer;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let outputExceeded = false;
    let settled = false;
    let spawnFailed = false;
    let spawnError = null;
    let inputFileError = null;
    let stdinTransportError = null;
    let inputPipelineError = null;
    let outputError = null;
    let outputCreated = false;
    let outputBytes = 0;
    let killRequested = false;
    let inputTask = Promise.resolve();
    let outputTask = Promise.resolve();
    const stdout = [];
    const stderr = [];

    const terminate = () => {
      if (killRequested || !child) {
        return;
      }
      killRequested = true;
      void Promise.resolve(terminateImpl(child)).catch(() => {
        child.kill("SIGKILL");
      });
    };
    const onAbort = () => {
      terminate();
    };

    const finish = async (error, result) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (abortSignal) {
        abortSignal.removeEventListener("abort", onAbort);
      }
      if (error) {
        if (outputPath && outputCreated) {
          try {
            await fs.promises.rm(outputPath, { force: true });
          } catch {
            logCleanupFailure();
          }
        }
        reject(error);
      } else {
        resolve(result);
      }
    };

    const extraPaths = Array.isArray(extraSensitivePaths) ? extraSensitivePaths : [];

    try {
      const stdio = [inputPath ? "pipe" : "ignore", "pipe", "pipe"];
      if (outputPath) {
        stdio.push("pipe");
      }
      child = spawnImpl(executable, args, {
        shell: false,
        windowsHide: true,
        stdio,
        ...(env ? { env } : {}),
      });
    } catch (error) {
      void finish(
        processingError(
          "PROCESSING_FAILED",
          "Media processing could not be started.",
          createDiagnostics("spawn", "", [inputPath, outputPath, ...extraPaths], { error })
        )
      );
      return;
    }

    if (inputPath) {
      const inputStream = fs.createReadStream(inputPath);
      inputStream.once("error", (error) => {
        if (
          error &&
          error.code !== "EPIPE" &&
          error.code !== "ERR_STREAM_PREMATURE_CLOSE" &&
          !inputFileError
        ) {
          inputFileError = error;
        }
      });
      child.stdin.on("error", (error) => {
        if (error && (error.code === "EPIPE" || error.code === "ERR_STREAM_PREMATURE_CLOSE")) {
          if (!stdinTransportError) {
            stdinTransportError = error;
          }
        }
      });
      inputTask = pipeline(inputStream, child.stdin).catch((error) => {
        if (inputFileError) {
          terminate();
          return;
        }
        if (stdinTransportError) {
          return;
        }
        if (error && (error.code === "EPIPE" || error.code === "ERR_STREAM_PREMATURE_CLOSE")) {
          if (!stdinTransportError) {
            stdinTransportError = error;
          }
          return;
        }
        if (!inputPipelineError) {
          inputPipelineError = error;
        }
        terminate();
      });
    }

    if (outputPath) {
      const outputStream = fs.createWriteStream(outputPath, { flags: "wx", mode: 0o600 });
      const outputLimit = new Transform({
        transform(chunk, _encoding, callback) {
          outputBytes += chunk.length;
          if (outputBytes > maxOutputBytes) {
            callback(new MediaError("OUTPUT_TOO_LARGE", "The media output exceeds the configured size limit."));
            return;
          }
          callback(null, chunk);
        },
      });
      outputStream.once("open", () => {
        outputCreated = true;
      });
      outputTask = pipeline(child.stdio[3], outputLimit, outputStream).catch((error) => {
        if (!outputError) {
          outputError = error;
        }
        terminate();
      });
    }

    if (abortSignal) {
      abortSignal.addEventListener("abort", onAbort, { once: true });
    }
    timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxStdoutBytes) {
        outputExceeded = true;
        terminate();
        return;
      }
      stdout.push(chunk);
      if (onStdoutChunk) {
        try {
          onStdoutChunk(chunk);
        } catch {
          outputExceeded = true;
          terminate();
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      if (stderrBytes < maxStderrBytes) {
        const remaining = maxStderrBytes - stderrBytes;
        const captured = chunk.subarray(0, remaining);
        stderrBytes += captured.length;
        stderr.push(captured);
      }
      if (onStderrChunk) {
        try {
          onStderrChunk(chunk);
        } catch {
          outputExceeded = true;
          terminate();
        }
      }
    });

    child.once("error", (error) => {
      spawnFailed = true;
      spawnError = error;
    });

    child.once("close", (code, exitSignal) => {
      Promise.all([inputTask, outputTask]).then(() => {
        const stderrText = Buffer.concat(stderr).toString("utf8");
        const sensitivePaths = [inputPath, outputPath, ...extraPaths];
        if (abortSignal && abortSignal.aborted) {
          void finish(
            processingError(
              "PROCESSING_CANCELLED",
              "The media job was cancelled.",
              createDiagnostics("cancelled", stderrText, sensitivePaths, { signal: exitSignal })
            )
          );
        } else if (timedOut) {
          void finish(
            processingError(
              "PROCESSING_TIMEOUT",
              "Media processing exceeded its time limit.",
              createDiagnostics("timeout", stderrText, sensitivePaths, { signal: exitSignal })
            )
          );
        } else if (outputExceeded) {
          void finish(
            processingError(
              "PROCESSING_FAILED",
              "Media processing produced invalid output.",
              createDiagnostics("output_limit", stderrText, sensitivePaths, { signal: exitSignal })
            )
          );
        } else if (spawnFailed) {
          void finish(
            processingError(
              "PROCESSING_FAILED",
              "Media processing could not be completed.",
              createDiagnostics("spawn", stderrText, sensitivePaths, {
                error: spawnError,
                signal: exitSignal,
              })
            )
          );
        } else if (inputFileError) {
          void finish(
            processingError(
              "PROCESSING_FAILED",
              "Media processing could not be completed.",
              createDiagnostics("stream", stderrText, sensitivePaths, {
                error: inputFileError,
                signal: exitSignal,
              })
            )
          );
        } else if (outputError) {
          void finish(
            processingError(
              outputError.code === "OUTPUT_TOO_LARGE" ? "OUTPUT_TOO_LARGE" : "PROCESSING_FAILED",
              outputError.code === "OUTPUT_TOO_LARGE"
                ? "The media output exceeds the configured size limit."
                : "Media processing could not be completed.",
              createDiagnostics("stream", stderrText, sensitivePaths, {
                error: outputError,
                signal: exitSignal,
              })
            )
          );
        } else if (code !== 0) {
          void finish(
            processingError(
              "INVALID_MEDIA",
              "The source is not a supported media file.",
              createDiagnostics("exit", stderrText, sensitivePaths, {
                exitCode: code,
                signal: exitSignal,
              })
            )
          );
        } else if (inputPipelineError) {
          void finish(
            processingError(
              "PROCESSING_FAILED",
              "Media processing could not be completed.",
              createDiagnostics("stream", stderrText, sensitivePaths, {
                error: inputPipelineError,
                signal,
              })
            )
          );
        } else {
          void finish(null, {
            stdout: Buffer.concat(stdout).toString("utf8"),
            stderr: Buffer.concat(stderr).toString("utf8"),
          });
        }
      });
    });
  });
}

module.exports = { runChildProcess, terminateProcessTree };
