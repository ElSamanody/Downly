const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { runChildProcess, terminateProcessTree } = require("../src/utils/childProcess");
const { probeMedia } = require("../src/services/mediaProbeService");
const { convertToMp3, convertToMp4 } = require("../src/services/mediaConvertService");
const {
  createMediaJob,
  expireJobs,
  getMediaJob,
  getMediaOutput,
} = require("../src/services/mediaJobService");

function fakeChild(onStart, onKill = () => {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.stdio = [child.stdin, child.stdout, child.stderr, new PassThrough()];
  let closed = false;
  child.close = (code = 0, signal = null) => {
    if (closed) {
      return;
    }
    closed = true;
    child.stdout.end();
    child.stderr.end();
    child.stdin.end();
    child.stdio[3].end();
    child.emit("close", code, signal);
  };
  child.kill = () => {
    onKill();
    if (!closed) {
      setImmediate(() => child.close(null, "SIGKILL"));
    }
    return true;
  };
  onStart(child);
  return child;
}

async function createProbeInput(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-probe-duration-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const inputPath = path.join(directory, "input.mp3");
  await fs.writeFile(inputPath, "mock media");
  return inputPath;
}

function probeSpawn(stdout, exitCode = 0) {
  return () =>
    fakeChild((child) => {
      child.stdin.resume();
      setImmediate(() => {
        child.stdout.end(stdout);
        child.close(exitCode);
      });
    });
}

async function probeFixture(t, metadata, options = {}) {
  const inputPath = await createProbeInput(t);
  const stdout = typeof metadata === "string" ? metadata : JSON.stringify(metadata);
  const result = await probeMedia(inputPath, {
    ...options,
    spawnImpl: options.spawnImpl || probeSpawn(stdout),
  });
  return { inputPath, result };
}

test("spawns with shell disabled and bounds child stdout/stderr", async (t) => {
  let spawnOptions;
  const spawnImpl = (_executable, _args, options) => {
    spawnOptions = options;
    return fakeChild((child) => {
      setImmediate(() => {
        child.stdout.write("progress");
        child.stderr.write("diagnostic");
        child.close(0);
      });
    });
  };

  const result = await runChildProcess("fake", ["--safe-arg"], {
    timeoutMs: 1000,
    maxStdoutBytes: 32,
    maxStderrBytes: 2,
    spawnImpl,
  });
  assert.equal(spawnOptions.shell, false);
  assert.deepEqual(spawnOptions.stdio, ["ignore", "pipe", "pipe"]);
  assert.equal(result.stdout, "progress");
  assert.equal(result.stderr.length, 2);

  const capped = runChildProcess("fake", [], {
    timeoutMs: 1000,
    maxStdoutBytes: 2,
    spawnImpl: () =>
      fakeChild((child) => {
        setImmediate(() => {
          child.stdout.write("too much");
          child.close(1);
        });
      }),
  });
  await assert.rejects(capped, (error) => error.code === "PROCESSING_FAILED");
  t.mock.restoreAll();
});

test("terminates child processes on timeout", async () => {
  let wasKilled = false;
  await assert.rejects(
    runChildProcess("fake", [], {
      timeoutMs: 5,
      spawnImpl: () =>
        fakeChild(() => {}, () => {
          wasKilled = true;
        }),
    }),
    (error) => error.code === "PROCESSING_TIMEOUT"
  );
  assert.equal(wasKilled, true);
});

test("enforces output byte limits and removes partial output files", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-child-output-limit-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outputPath = path.join(directory, "too-large.mp4");
  let wasKilled = false;

  await assert.rejects(
    runChildProcess("fake", [], {
      timeoutMs: 1000,
      outputPath,
      maxOutputBytes: 4,
      spawnImpl: () =>
        fakeChild(
          (child) => {
            setImmediate(() => {
              child.stdio[3].write("too large");
              child.close(1);
            });
          },
          () => {
            wasKilled = true;
          }
        ),
    }),
    { code: "OUTPUT_TOO_LARGE" }
  );
  assert.equal(wasKilled, true);
  await assert.rejects(fs.stat(outputPath), { code: "ENOENT" });
});

test("uses taskkill tree termination on Windows without a shell", async () => {
  let invocation;
  const killer = new EventEmitter();
  const child = {
    pid: 1234,
    kill(signal) {
      this.killSignal = signal;
      return true;
    },
  };
  await terminateProcessTree(child, {
    platform: "win32",
    systemRoot: "C:\\Windows",
    spawnImpl(executable, args, options) {
      invocation = { executable, args, options };
      setImmediate(() => killer.emit("close", 0, null));
      return killer;
    },
  });
  assert.equal(invocation.executable, "C:\\Windows\\System32\\taskkill.exe");
  assert.deepEqual(invocation.args, ["/PID", "1234", "/T", "/F"]);
  assert.equal(invocation.options.shell, false);
  assert.equal(child.killSignal, "SIGKILL");
});

test("preserves output stream failures", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-child-output-error-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outputPath = path.join(directory, "output.media");

  await assert.rejects(
    runChildProcess("fake", [], {
      timeoutMs: 1000,
      outputPath,
      spawnImpl: () =>
        fakeChild((child) => {
          setImmediate(() => {
            const error = new Error("output failed");
            error.code = "EIO";
            child.stdio[3].destroy(error);
          });
        }),
    }),
    (error) => {
      assert.equal(error.code, "PROCESSING_FAILED");
      assert.equal(error.diagnostics.kind, "stream");
      assert.equal(error.diagnostics.errorCode, "EIO");
      return true;
    }
  );
  await assert.rejects(fs.stat(outputPath), { code: "ENOENT" });
});

test("preserves safe spawn failure diagnostics", async () => {
  const spawnFailure = Object.assign(new Error("details must not be logged"), {
    code: "ENOENT",
    syscall: "spawn ffprobe",
    path: "C:\\private\\tools\\ffprobe.exe",
  });
  const result = runChildProcess("ffprobe", [], {
    timeoutMs: 1000,
    spawnImpl: () =>
      fakeChild((child) => {
        setImmediate(() => {
          child.emit("error", spawnFailure);
          child.close(-2);
        });
      }),
  });

  await assert.rejects(result, (error) => {
    assert.equal(error.code, "PROCESSING_FAILED");
    assert.equal(error.diagnostics.kind, "spawn");
    assert.equal(error.diagnostics.errorCode, "ENOENT");
    assert.equal(error.diagnostics.syscall, "spawn ffprobe");
    assert.equal(JSON.stringify(error.diagnostics).includes("private"), false);
    return true;
  });
});

test("preserves safe stream failure diagnostics without filesystem paths", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-child-stream-error-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const missingInput = path.join(directory, "missing source.media");

  await assert.rejects(
    runChildProcess("fake", [], {
      timeoutMs: 1000,
      inputPath: missingInput,
      spawnImpl: () => fakeChild(() => {}),
    }),
    (error) => {
      assert.equal(error.code, "PROCESSING_FAILED");
      assert.equal(error.diagnostics.kind, "stream");
      assert.equal(error.diagnostics.errorCode, "ENOENT");
      assert.equal(error.diagnostics.syscall, "open");
      assert.equal(JSON.stringify(error.diagnostics).includes(directory), false);
      return true;
    }
  );
});

test("succeeds when child exits zero after stdin closes early", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-child-partial-input-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const inputPath = path.join(directory, "partial-input.media");
  await fs.writeFile(inputPath, Buffer.alloc(1024 * 1024));

  const result = await runChildProcess("fake", [], {
    timeoutMs: 1000,
    inputPath,
    spawnImpl: () =>
      fakeChild((child) => {
        child.stdin.once("data", () => {
          const error = new Error("stdin closed");
          error.code = "ERR_STREAM_PREMATURE_CLOSE";
          child.stdin.destroy(error);
          setImmediate(() => child.close(0));
        });
        setImmediate(() => child.stdin.write("partial"));
      }),
  });

  assert.equal(result.stdout, "");
});

test("does not ignore EPIPE when child exits non-zero", async () => {
  await assert.rejects(
    runChildProcess("fake", [], {
      timeoutMs: 1000,
      inputPath: __filename,
      spawnImpl: () =>
        fakeChild((child) => {
          setImmediate(() => {
            const error = new Error("broken pipe");
            error.code = "EPIPE";
            child.stdin.destroy(error);
            child.close(7, "SIGTERM");
          });
        }),
    }),
    (error) => {
      assert.equal(error.code, "INVALID_MEDIA");
      assert.equal(error.diagnostics.kind, "exit");
      assert.equal(error.diagnostics.exitCode, 7);
      return true;
    }
  );
});

test("captures bounded, redacted stderr and non-zero exit details", async () => {
  const workspacePath = path.join(
    os.tmpdir(),
    "downly-media-jobs",
    "a".repeat(64),
    "input.source"
  );
  const windowsPath =
    "'C:\\Users\\Downly User\\AppData\\Local\\Temp\\downly-media-jobs\\b" +
    "b".repeat(63) +
    "\\output.mp3'";
  const unquotedWindowsPath =
    "C:\\Users\\Downly User\\AppData\\Local\\Temp\\downly-media-jobs\\c" +
    "c".repeat(63) +
    "\\output.mp3";
  const stderrText =
    `failed https://user:secret@media.example/private?token=hidden ` +
    `${windowsPath} '${workspacePath}' ${unquotedWindowsPath} ` +
    "diagnostic detail ".repeat(300);

  await assert.rejects(
    runChildProcess("ffprobe", [], {
      timeoutMs: 1000,
      spawnImpl: () =>
        fakeChild((child) => {
          setImmediate(() => {
            child.stderr.write(stderrText);
            child.close(7, "SIGTERM");
          });
        }),
    }),
    (error) => {
      const { diagnostics } = error;
      assert.equal(error.code, "INVALID_MEDIA");
      assert.equal(diagnostics.kind, "exit");
      assert.equal(diagnostics.exitCode, 7);
      assert.equal(diagnostics.signal, "SIGTERM");
      assert(diagnostics.stderrExcerpt.length <= 2000);
      assert(diagnostics.stderrExcerpt.includes("[URL]"));
      assert(diagnostics.stderrExcerpt.includes("[PATH]"));
      assert.equal(diagnostics.stderrExcerpt.includes("https://"), false);
      assert.equal(diagnostics.stderrExcerpt.includes("secret"), false);
      assert.equal(diagnostics.stderrExcerpt.includes("hidden"), false);
      assert.equal(diagnostics.stderrExcerpt.includes("Downly User"), false);
      assert.equal(diagnostics.stderrExcerpt.includes(workspacePath), false);
      return true;
    }
  );
});

test("removes a partial child output when processing times out", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-child-timeout-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const outputPath = path.join(directory, "partial.mp3");

  await assert.rejects(
    runChildProcess("fake", [], {
      timeoutMs: 25,
      outputPath,
      spawnImpl: () =>
        fakeChild((child) => {
          setImmediate(() => child.stdio[3].write("partial media"));
        }),
    }),
    (error) => error.code === "PROCESSING_TIMEOUT"
  );
  await assert.rejects(fs.stat(outputPath), { code: "ENOENT" });
});

test("probes and converts local media through mocked FFmpeg processes", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-media-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const inputPath = path.join(directory, "input.mp4");
  const outputPath = path.join(directory, "output.mp3");
  await fs.writeFile(inputPath, "mock media input");
  const metadataJson = JSON.stringify({
    format: {
      duration: "2",
      format_name: "mov,mp4,m4a,3gp,3g2,mj2",
      format_long_name: "QuickTime / MOV",
      tags: { major_brand: "isom" },
    },
    streams: [
      { codec_type: "video", codec_name: "h264", width: 320, height: 240 },
      { codec_type: "audio", codec_name: "aac", channels: 1 },
    ],
  });
  let probeArguments;
  let probeSpawnOptions;
  const probeSpawn = (_executable, args, spawnOptions) => {
    probeArguments = args;
    probeSpawnOptions = spawnOptions;
    return fakeChild((child) => {
      setImmediate(() => {
        child.stdout.end(metadataJson);
        child.close(0);
      });
    });
  };
  const metadata = await probeMedia(inputPath, { spawnImpl: probeSpawn });
  assert.equal(metadata.video.codec, "h264");
  assert.equal(metadata.video.width, 320);
  assert.equal(metadata.video.height, 240);
  assert.equal(metadata.audio.codec, "aac");
  assert.equal(metadata.audio.channels, 1);
  assert.equal(metadata.filenameMetadata.formatLongName, "QuickTime / MOV");
  assert.equal(metadata.filenameMetadata.majorBrand.trim(), "isom");
  assert(metadata.duration > 0 && metadata.duration <= 2 * 60 * 60);
  assert(metadata.size > 0);

  assert.equal(probeSpawnOptions.shell, false);
  assert.deepEqual(probeSpawnOptions.stdio, ["ignore", "pipe", "pipe"]);
  assert.equal(probeArguments.includes("pipe:0"), false);
  assert.equal(probeArguments[probeArguments.indexOf("-protocol_whitelist") + 1], "file");
  assert.equal(probeArguments[probeArguments.indexOf("-i") + 1], path.resolve(inputPath));
  assert.equal(
    probeArguments[probeArguments.indexOf("-show_entries") + 1],
    "format=duration,format_name,format_long_name:format_tags=major_brand:stream=codec_type,codec_name,width,height,channels,duration,duration_ts,time_base"
  );
  const progress = [];
  let convertArguments;
  const convertSpawn = (_executable, args) => {
    convertArguments = args;
    return fakeChild((child) => {
      child.stdin.resume();
      setImmediate(() => {
        child.stdout.write("out_time_us=1000000\n");
        child.stdio[3].write("mock mp3 output");
        child.close(0);
      });
    });
  };
  await convertToMp3(
    inputPath,
    outputPath,
    metadata.duration,
    (percent) => progress.push(percent),
    { spawnImpl: convertSpawn }
  );
  assert(convertArguments.includes("pipe:0"));
  assert(convertArguments.includes("pipe:3"));
  assert.equal((await fs.readFile(outputPath, "utf8")), "mock mp3 output");
  assert.equal(convertArguments[convertArguments.indexOf("-c:a") + 1], "libmp3lame");
  assert.equal(convertArguments[convertArguments.indexOf("-b:a") + 1], "192k");
  assert.equal(convertArguments[convertArguments.indexOf("-f") + 1], "mp3");
  assert(progress.length > 0);
  assert(progress.every((percent) => percent >= 0 && percent <= 99));
});

test("accepts format duration, stream duration, and duration_ts/time_base", async (t) => {
  const stream = { codec_type: "audio", codec_name: "mp3" };
  const formatDuration = await probeFixture(t, {
    format: { format_name: "mp3", duration: "2.5" },
    streams: [stream],
  });
  assert.equal(formatDuration.result.duration, 2.5);

  const streamDuration = await probeFixture(t, {
    format: { format_name: "mp3" },
    streams: [{ ...stream, duration: "3.25" }],
  });
  assert.equal(streamDuration.result.duration, 3.25);

  const derivedDuration = await probeFixture(t, {
    format: { format_name: "mp3" },
    streams: [{ ...stream, duration_ts: "88200", time_base: "1/44100" }],
  });
  assert.equal(derivedDuration.result.duration, 2);
});

test("rejects malformed rational time bases and missing duration metadata", async (t) => {
  for (const timeBase of ["1/0", "0/44100", "1", "invalid"]) {
    await assert.rejects(
      probeFixture(t, {
        format: { format_name: "mp3" },
        streams: [
          { codec_type: "audio", codec_name: "mp3", duration_ts: "44100", time_base: timeBase },
        ],
      }),
      {
        code: "INVALID_MEDIA",
        message: "The media duration could not be determined.",
      }
    );
  }

  await assert.rejects(
    probeFixture(t, {
      format: { format_name: "mp3" },
      streams: [{ codec_type: "audio", codec_name: "mp3" }],
    }),
    {
      code: "INVALID_MEDIA",
      message: "The media duration could not be determined.",
    }
  );
});

test("rejects zero, negative, NaN, Infinity, and malformed duration values", async (t) => {
  for (const value of [0, -1, "NaN", "Infinity", "-Infinity", "", "not-a-number", null]) {
    await assert.rejects(
      probeFixture(t, {
        format: { format_name: "mp3", duration: value },
        streams: [
          {
            codec_type: "audio",
            codec_name: "mp3",
            duration: value,
            duration_ts: value,
            time_base: "1/44100",
          },
        ],
      }),
      { code: "INVALID_MEDIA", message: "The media duration could not be determined." }
    );
  }

  await assert.rejects(
    probeFixture(
      t,
      '{"format":{"format_name":"mp3","duration":1e400},"streams":[{"codec_type":"audio","codec_name":"mp3","duration":1e400}]}'
    ),
    { code: "INVALID_MEDIA", message: "The media duration could not be determined." }
  );
});

test("logs sanitized diagnostics separately for source and final MP3 probes", async (t) => {
  const calls = [];
  t.mock.method(console, "error", (...args) => calls.push(args));
  const metadataByPhase = {
    source: {
      format: { format_name: "mp3" },
      streams: [
        {
          codec_type: "audio",
          codec_name: "aac",
          duration_ts: "88200",
          time_base: "1/0",
        },
      ],
    },
    final_mp3: {
      format: { format_name: "mp3" },
      streams: [{ codec_type: "audio", codec_name: "mp3" }],
    },
  };
  const inputPaths = [];
  for (const probePhase of ["source", "final_mp3"]) {
    const inputPath = await createProbeInput(t);
    inputPaths.push(inputPath);
    await assert.rejects(
      probeMedia(inputPath, {
        probePhase,
        spawnImpl: probeSpawn(JSON.stringify(metadataByPhase[probePhase])),
      }),
      {
        code: "INVALID_MEDIA",
        message: "The media duration could not be determined.",
      }
    );
  }

  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map(([message, details]) => [message, details.probePhase]),
    [
      ["Media probe duration unavailable:", "source"],
      ["Media probe duration unavailable:", "final_mp3"],
    ]
  );
  assert.deepEqual(calls.map(([, details]) => details), [
    {
      probePhase: "source",
      formatDurationAvailable: false,
      formatDurationValid: false,
      streamDurationAvailable: false,
      streamDurationValid: false,
      durationTsAvailable: true,
      durationTsValid: true,
      timeBaseAvailable: true,
      timeBaseValid: false,
      durationTsTimeBaseValid: false,
    },
    {
      probePhase: "final_mp3",
      formatDurationAvailable: false,
      formatDurationValid: false,
      streamDurationAvailable: false,
      streamDurationValid: false,
      durationTsAvailable: false,
      durationTsValid: false,
      timeBaseAvailable: false,
      timeBaseValid: false,
      durationTsTimeBaseValid: false,
    },
  ]);
  const serialized = JSON.stringify(calls);
  for (const inputPath of inputPaths) {
    if (inputPath) {
      assert.equal(serialized.includes(inputPath), false);
    }
  }
  assert.equal(serialized.includes("mock media"), false);
});

test("keeps malformed JSON, FFprobe exit failure, and timeout errors distinct", async (t) => {
  const inputPath = await createProbeInput(t);
  await assert.rejects(
    probeMedia(inputPath, { spawnImpl: probeSpawn("{ invalid json") }),
    {
      code: "INVALID_MEDIA",
      message: "The source is not a supported media file.",
    }
  );

  await assert.rejects(
    probeMedia(inputPath, { spawnImpl: probeSpawn("", 1) }),
    (error) => {
      assert.equal(error.code, "INVALID_MEDIA");
      assert.equal(error.message, "The source is not a supported media file.");
      assert.equal(error.diagnostics.kind, "exit");
      return true;
    }
  );

  await assert.rejects(
    probeMedia(inputPath, {
      timeoutMs: 10,
      spawnImpl: () =>
        fakeChild((child) => {
          child.stdin.resume();
        }),
    }),
    (error) => {
      assert.equal(error.code, "PROCESSING_TIMEOUT");
      assert.equal(error.diagnostics.kind, "timeout");
      return true;
    }
  );
});

test("remuxes H.264 and AAC into MP4 without re-encoding", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-video-remux-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const inputPath = path.join(directory, "input.mkv");
  const outputPath = path.join(directory, "output.mp4");
  await fs.writeFile(inputPath, "mock source");
  let invocation;

  await convertToMp4(
    inputPath,
    outputPath,
    30,
    { video: { codec: "h264" }, audio: { codec: "aac" } },
    () => {},
    {
      spawnImpl(_executable, args) {
        invocation = args;
        return fakeChild((child) => {
          child.stdin.resume();
          setImmediate(() => {
            child.stdio[3].write("mock mp4");
            child.close(0);
          });
        });
      },
    }
  );

  assert.equal(invocation[invocation.indexOf("-c:v") + 1], "copy");
  assert.equal(invocation[invocation.indexOf("-c:a") + 1], "copy");
  assert.equal(invocation[invocation.indexOf("-f") + 1], "mp4");
  assert.equal(invocation.includes("libx264"), false);
  assert.equal(invocation.includes("aac"), false);
  assert.equal(invocation.includes("scale"), false);
});

test("transcodes incompatible video and audio while preserving source dimensions", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-video-transcode-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const inputPath = path.join(directory, "input.webm");
  const outputPath = path.join(directory, "output.mp4");
  await fs.writeFile(inputPath, "mock source");
  let invocation;

  await convertToMp4(
    inputPath,
    outputPath,
    30,
    { video: { codec: "vp9", height: 720 }, audio: { codec: "opus" } },
    () => {},
    {
      spawnImpl(_executable, args) {
        invocation = args;
        return fakeChild((child) => {
          child.stdin.resume();
          setImmediate(() => {
            child.stdio[3].write("mock mp4");
            child.close(0);
          });
        });
      },
    }
  );

  assert.equal(invocation[invocation.indexOf("-c:v") + 1], "libx264");
  assert.equal(invocation[invocation.indexOf("-preset") + 1], "medium");
  assert.equal(invocation[invocation.indexOf("-crf") + 1], "20");
  assert.equal(invocation[invocation.indexOf("-c:a") + 1], "aac");
  assert.equal(invocation[invocation.indexOf("-b:a") + 1], "192k");
  assert.equal(invocation.includes("scale"), false);
});

test("copies an existing MP3 audio stream without re-encoding", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-mp3-copy-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const inputPath = path.join(directory, "input.mp3");
  const outputPath = path.join(directory, "output.mp3");
  await fs.writeFile(inputPath, "mock source");
  let invocation;

  await convertToMp3(inputPath, outputPath, 30, () => {}, {
    copyAudio: true,
    spawnImpl(_executable, args) {
      invocation = args;
      return fakeChild((child) => {
        child.stdin.resume();
        setImmediate(() => {
          child.stdio[3].write("mock mp3");
          child.close(0);
        });
      });
    },
  });

  assert.equal(invocation[invocation.indexOf("-c:a") + 1], "copy");
  assert.equal(invocation.includes("libmp3lame"), false);
});

test("rejects malformed media and playlists without exposing FFmpeg diagnostics", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-invalid-media-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const invalidPath = path.join(directory, "invalid.bin");
  const playlistPath = path.join(directory, "playlist.m3u8");

  await fs.writeFile(invalidPath, "not media");
  await assert.rejects(
    probeMedia(invalidPath, {
      spawnImpl: () =>
        fakeChild((child) => {
          child.stdin.resume();
          setImmediate(() => child.close(1));
        }),
    }),
    (error) => error.code === "INVALID_MEDIA"
  );

  await fs.writeFile(playlistPath, "#EXTM3U\n#EXTINF:10,\nfile:///private/secret.ts\n");
  await assert.rejects(
    probeMedia(playlistPath, {
      spawnImpl: () =>
        fakeChild((child) => {
          child.stdin.resume();
          setImmediate(() => child.close(1));
        }),
    }),
    (error) => error.code === "INVALID_MEDIA"
  );
});

test("validates input paths, redacts probed paths in stderr, and honors cancellation", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-probe-safety-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const inputPath = path.join(directory, "sample-media.mp3");
  await fs.writeFile(inputPath, "mock media");

  for (const badPath of ["", "   ", "bad\0path.mp3", null, directory]) {
    await assert.rejects(
      probeMedia(badPath, {
        spawnImpl: () => {
          throw new Error("should not spawn ffprobe");
        },
      }),
      { code: "INVALID_MEDIA" }
    );
  }

  const originalLstat = fs.lstat.bind(fs);
  const symlinkPath = path.join(directory, "link.mp3");
  t.mock.method(fs, "lstat", async (target, ...args) => {
    if (path.resolve(target) === path.resolve(symlinkPath)) {
      return {
        isSymbolicLink: () => true,
        isFile: () => false,
      };
    }
    return originalLstat(target, ...args);
  });
  await assert.rejects(
    probeMedia(symlinkPath, {
      spawnImpl: () => {
        throw new Error("should not spawn ffprobe for symlink");
      },
    }),
    { code: "INVALID_MEDIA" }
  );
  t.mock.restoreAll();

  await assert.rejects(
    probeMedia(inputPath, {
      spawnImpl: () =>
        fakeChild((child) => {
          setImmediate(() => {
            child.stderr.write(`Error opening ${inputPath}: Invalid data found`);
            child.close(1);
          });
        }),
    }),
    (error) => {
      assert.equal(error.code, "INVALID_MEDIA");
      assert(error.diagnostics.stderrExcerpt.includes("[PATH]"));
      assert.equal(error.diagnostics.stderrExcerpt.includes(inputPath), false);
      assert.equal(error.diagnostics.stderrExcerpt.includes("downly-probe-safety-"), false);
      return true;
    }
  );

  const controller = new AbortController();
  let killed = false;
  const probePromise = probeMedia(inputPath, {
    signal: controller.signal,
    spawnImpl: () =>
      fakeChild(
        () => {
          setImmediate(() => controller.abort());
        },
        () => {
          killed = true;
        }
      ),
  });
  await assert.rejects(probePromise, { code: "PROCESSING_CANCELLED" });
  assert.equal(killed, true);
});

test("probes real converted MP3, MP4 video, invalid media, and independent MP3 pipeline via direct file paths", async (t) => {
  const ffmpegBin = process.env.FFMPEG_PATH || "ffmpeg";
  const ffprobeBin = process.env.FFPROBE_PATH || "ffprobe";
  const hasFfmpeg =
    spawnSync(ffmpegBin, ["-version"], { stdio: "ignore" }).status === 0 &&
    spawnSync(ffprobeBin, ["-version"], { stdio: "ignore" }).status === 0;
  assert.equal(hasFfmpeg, true, "ffmpeg and ffprobe must be available for local media tests");

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-real-probe-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const wavPath = path.join(directory, "source.wav");
  const mp3Path = path.join(directory, "converted.mp3");
  const mp4Path = path.join(directory, "sample.mp4");
  const corruptPath = path.join(directory, "corrupt.mp3");

  const wavResult = spawnSync(
    ffmpegBin,
    ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "1.5", wavPath],
    { stdio: "ignore" }
  );
  assert.equal(wavResult.status, 0);

  await convertToMp3(wavPath, mp3Path, 1.5, () => {}, { ffmpegPath: ffmpegBin });
  const mp3Probe = await probeMedia(mp3Path, {
    ffprobePath: ffprobeBin,
    probePhase: "final_mp3",
  });
  assert(mp3Probe.container.split(",").includes("mp3"));
  assert.equal(mp3Probe.video, null);
  assert.equal(mp3Probe.audio.codec, "mp3");
  assert.equal(mp3Probe.audio.channels, 2);
  assert(mp3Probe.duration > 1 && mp3Probe.duration < 2.5);
  assert(mp3Probe.size > 0);

  const mp4Result = spawnSync(
    ffmpegBin,
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=320x240:d=1",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=44100:cl=stereo",
      "-t",
      "1",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      "-shortest",
      mp4Path,
    ],
    { stdio: "ignore" }
  );
  assert.equal(mp4Result.status, 0);

  const mp4Probe = await probeMedia(mp4Path, {
    ffprobePath: ffprobeBin,
    probePhase: "final_video",
  });
  assert(mp4Probe.container.split(",").includes("mp4"));
  assert.equal(mp4Probe.filenameMetadata.majorBrand.trim(), "isom");
  assert.equal(mp4Probe.video.codec, "h264");
  assert.equal(mp4Probe.video.width, 320);
  assert.equal(mp4Probe.video.height, 240);
  assert.equal(mp4Probe.audio.codec, "aac");
  assert(mp4Probe.duration > 0.5 && mp4Probe.duration < 2);

  await fs.writeFile(corruptPath, "not a valid mp3 stream at all");
  await assert.rejects(
    probeMedia(corruptPath, { ffprobePath: ffprobeBin, probePhase: "final_mp3" }),
    { code: "INVALID_MEDIA" }
  );

  // Exercise the independent MP3 pipeline (mediaJobService) with locally mocked HTTP delivery.
  const wavBytes = await fs.readFile(wavPath);
  t.mock.method(http, "request", (_options, callback) => {
    const request = new EventEmitter();
    request.setTimeout = () => {};
    request.destroy = () => {};
    request.end = () => {
      const response = new PassThrough();
      response.statusCode = 200;
      response.headers = { "content-length": String(wavBytes.length) };
      callback(response);
      setImmediate(() => response.end(wavBytes));
    };
    return request;
  });

  const jobId = await createMediaJob("http://8.8.8.8/sample.wav", ["mp3"]);
  t.after(async () => {
    const future = Date.now() + 2 * 60 * 60 * 1000;
    const realNow = Date.now;
    Date.now = () => future;
    try {
      await expireJobs();
    } finally {
      Date.now = realNow;
    }
  });
  let job;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    job = getMediaJob(jobId);
    if (job && (job.status === "completed" || job.status === "failed")) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(job.status, "completed");
  assert.equal(job.outputs.mp3.status, "ready");
  assert(job.media.duration > 1 && job.media.duration < 2.5);

  const output = getMediaOutput(jobId, "mp3");
  assert.equal(output.kind, "ready");
  try {
    const pipelineMp3Probe = await probeMedia(output.filePath, {
      ffprobePath: ffprobeBin,
      probePhase: "final_mp3",
    });
    assert(pipelineMp3Probe.container.split(",").includes("mp3"));
    assert.equal(pipelineMp3Probe.audio.codec, "mp3");
    assert(pipelineMp3Probe.duration > 1 && pipelineMp3Probe.duration < 2.5);
  } finally {
    output.release();
  }
});
