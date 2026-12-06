const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const {
  downloadMediaFormat,
  downloadYouTubeFormat,
  extractMediaInfo,
  extractYouTubeInfo,
} = require("../src/services/ytDlpService");

const VIDEO_ID = "BaW_jenozKc";
const config = {
  ytDlpPath: "C:\\tools\\yt-dlp.exe",
  ffmpegPath: "C:\\tools\\ffmpeg.exe",
  analysisTimeoutMs: 1000,
  jobTimeoutMs: 1000,
  maxDownloadBytes: 1024,
  maxOutputBytes: 1024,
};

function fakeChild(onStart) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.stdio = [child.stdin, child.stdout, child.stderr];
  child.kill = () => {
    setImmediate(() => child.close(null, "SIGKILL"));
    return true;
  };
  child.close = (code = 0, signal = null) => {
    child.stdout.end();
    child.stderr.end();
    child.stdin.end();
    child.emit("close", code, signal);
  };
  onStart(child);
  return child;
}

function downloadWithStdout(stdout) {
  return downloadYouTubeFormat(
    `https://www.youtube.com/watch?v=${VIDEO_ID}`,
    "137",
    { directory: "C:\\temp\\workspace" },
    {
      config,
      spawnImpl() {
        return fakeChild((child) => {
          setImmediate(() => {
            if (stdout) {
              child.stdout.write(stdout);
            }
            child.close(0);
          });
        });
      },
    }
  );
}

test("keeps generic yt-dlp service names with YouTube compatibility aliases", () => {
  assert.equal(extractYouTubeInfo, extractMediaInfo);
  assert.equal(downloadYouTubeFormat, downloadMediaFormat);
});

test("extracts bounded, URL-free YouTube metadata with fixed arguments", async () => {
  let invocation;
  const info = {
    extractor_key: "youtube",
    id: VIDEO_ID,
    title: "Test video",
    duration: 60,
    thumbnail: `https://i.ytimg.com/vi/${VIDEO_ID}/default.jpg`,
    formats: [
      {
        format_id: "137",
        ext: "mp4",
        height: 1080,
        vcodec: "avc1",
        acodec: "none",
        url: "https://media.example.test/private",
      },
    ],
  };

  const result = await extractYouTubeInfo(
    `https://youtu.be/${VIDEO_ID}`,
    {
      config,
      env: {
        PATH: "C:\\tools",
        HTTPS_PROXY: "http://proxy.example.test",
        PYTHONPATH: "C:\\untrusted",
      },
      spawnImpl(executable, args, options) {
        invocation = { executable, args, options };
        return fakeChild((child) => {
          setImmediate(() => {
            child.stdout.write(JSON.stringify(info));
            child.close(0);
          });
        });
      },
    }
  );

  assert.equal(invocation.executable, config.ytDlpPath);
  assert.equal(invocation.options.shell, false);
  assert.equal(invocation.options.env.HTTPS_PROXY, undefined);
  assert.equal(invocation.options.env.PYTHONPATH, undefined);
  assert.equal(invocation.args.at(-1), `https://www.youtube.com/watch?v=${VIDEO_ID}`);
  assert(invocation.args.includes("--ignore-config"));
  assert(invocation.args.includes("--no-playlist"));
  const runtimeIndex = invocation.args.indexOf("--js-runtimes");
  assert.notEqual(runtimeIndex, -1);
  assert.equal(invocation.args[runtimeIndex + 1], `node:${process.execPath}`);
  assert.equal(invocation.args.includes("--no-warnings"), false);
  assert.equal(invocation.args.includes("--cookies"), false);
  assert.equal(result.formats[0].format_id, "137");
  assert.equal("url" in result.formats[0], false);
});

test("extracts TikTok metadata using its canonical platform URL", async () => {
  let invocation;
  const info = {
    extractor_key: "TikTok",
    id: "6742501081818877190",
    title: "Test TikTok",
    duration: 27,
    formats: [],
  };
  const result = await extractMediaInfo(
    "https://m.tiktok.com/@sample/video/6742501081818877190?lang=en",
    {
      config,
      spawnImpl(executable, args, options) {
        invocation = { executable, args, options };
        return fakeChild((child) => {
          setImmediate(() => {
            child.stdout.write(JSON.stringify(info));
            child.close(0);
          });
        });
      },
    }
  );
  assert.equal(
    invocation.args.at(-1),
    "https://www.tiktok.com/@sample/video/6742501081818877190"
  );
  assert.equal(result.extractor_key, "TikTok");
  assert.equal(result.id, "6742501081818877190");
});

test("downloads only a server-generated selector and reports progress", async () => {
  let invocation;
  const progress = [];
  const workspace = { directory: "C:\\temp\\workspace" };
  const result = await downloadYouTubeFormat(
    `https://www.youtube.com/watch?v=${VIDEO_ID}`,
    "137+140",
    workspace,
    {
      config,
      env: {
        PATH: "C:\\tools",
        HTTPS_PROXY: "http://proxy.example.test",
      },
      onProgress: (percent) => progress.push(percent),
      spawnImpl(executable, args, options) {
        invocation = { executable, args, options };
        return fakeChild((child) => {
          setImmediate(() => {
            child.stderr.write("DOWNLY_PROGRESS 42.8%\n");
            child.stdout.write(" \r\n  C:\\temp\\workspace\\download-137+251.mkv \t\r\n");
            child.close(0);
          });
        });
      },
    }
  );

  assert.equal(invocation.executable, config.ytDlpPath);
  assert.equal(invocation.options.shell, false);
  assert.equal(invocation.options.env.PATH, "C:\\tools");
  assert.equal(invocation.options.env.HTTPS_PROXY, undefined);
  assert.equal(invocation.args.includes("--ffmpeg-location"), false);
  assert.equal(invocation.args[invocation.args.indexOf("--format") + 1], "137+140");
  assert(invocation.args.includes("--no-playlist"));
  assert(invocation.args.includes("--downloader"));
  assert(invocation.args.includes("native"));
  const runtimeIndex = invocation.args.indexOf("--js-runtimes");
  assert.notEqual(runtimeIndex, -1);
  assert.equal(invocation.args[runtimeIndex + 1], `node:${process.execPath}`);
  assert.equal(invocation.args.includes("--no-warnings"), false);
  assert(invocation.args.includes("--max-filesize"));
  assert(invocation.args.includes("--merge-output-format"));
  assert.equal(
    invocation.args[invocation.args.indexOf("--merge-output-format") + 1],
    "mkv"
  );
  assert.deepEqual(progress, [42]);
  assert.equal(result.printedPath, "C:\\temp\\workspace\\download-137+251.mkv");
});

test("downloads a safe nonnumeric format selector through the generic service", async () => {
  let invocation;
  await downloadMediaFormat(
    `https://www.youtube.com/watch?v=${VIDEO_ID}`,
    "hls-720p+audio_128",
    { directory: "C:\\temp\\workspace" },
    {
      config,
      spawnImpl(executable, args, options) {
        invocation = { executable, args, options };
        return fakeChild((child) => {
          setImmediate(() => {
            child.stdout.write("C:\\temp\\workspace\\download-hls-720p.mkv\n");
            child.close(0);
          });
        });
      },
    }
  );

  assert.equal(
    invocation.args[invocation.args.indexOf("--format") + 1],
    "hls-720p+audio_128"
  );
  assert.equal(invocation.options.shell, false);
  assert(invocation.args.includes("--ignore-config"));
  assert.equal(
    invocation.args[invocation.args.indexOf("--merge-output-format") + 1],
    "mkv"
  );
});

test("downloads TikTok through the generic service using the canonical URL", async () => {
  let invocation;
  await downloadMediaFormat(
    "https://m.tiktok.com/@sample/video/6742501081818877190",
    "play_addr",
    { directory: "C:\\temp\\workspace" },
    {
      config,
      spawnImpl(executable, args, options) {
        invocation = { executable, args, options };
        return fakeChild((child) => {
          setImmediate(() => {
            child.stdout.write("C:\\temp\\workspace\\download-play_addr.mp4\n");
            child.close(0);
          });
        });
      },
    }
  );
  assert.equal(invocation.args.at(-1), "https://www.tiktok.com/@sample/video/6742501081818877190");
  assert.equal(
    invocation.args[invocation.args.indexOf("--format") + 1],
    "play_addr"
  );
  const maxFilesizeIndex = invocation.args.indexOf("--max-filesize");
  assert.notEqual(maxFilesizeIndex, -1);
  assert.equal(invocation.args[maxFilesizeIndex + 1], "1024");
});

test("passes configured FFmpeg location as one yt-dlp argument", async () => {
  let invocation;
  const ffmpegLocation = "C:\\Program Files\\FFmpeg\\bin\\ffmpeg.exe";
  await downloadYouTubeFormat(
    `https://www.youtube.com/watch?v=${VIDEO_ID}`,
    "137+140",
    { directory: "C:\\temp\\workspace" },
    {
      config: { ...config, ffmpegLocation },
      spawnImpl(executable, args, options) {
        invocation = { executable, args, options };
        return fakeChild((child) => {
          setImmediate(() => {
            child.stdout.write("C:\\temp\\workspace\\download-137+251.mkv\n");
            child.close(0);
          });
        });
      },
    }
  );

  const locationIndex = invocation.args.indexOf("--ffmpeg-location");
  assert.notEqual(locationIndex, -1);
  assert.equal(invocation.args[locationIndex + 1], ffmpegLocation);
  assert.equal(invocation.args.filter((argument) => argument === ffmpegLocation).length, 1);
  assert.equal(invocation.args.includes("Program"), false);
  assert.equal(invocation.options.shell, false);
});

test("logs post-processing failure category without stderr paths or URLs", async (t) => {
  const calls = [];
  t.mock.method(console, "error", (...args) => calls.push(args));
  const privatePath = "C:\\private\\FFmpeg\\bin\\ffmpeg.exe";
  const privateUrl = "https://private.example.test/video";

  await assert.rejects(
    downloadYouTubeFormat(
      `https://www.youtube.com/watch?v=${VIDEO_ID}`,
      "137+140",
      { directory: "C:\\temp\\workspace" },
      {
        config,
        spawnImpl() {
          return fakeChild((child) => {
            setImmediate(() => {
              child.stderr.write(
                `ERROR: Postprocessing: ffmpeg-location ${privatePath} does not exist ${privateUrl}\n`
              );
              child.close(1);
            });
          });
        },
      }
    ),
    { code: "YOUTUBE_DOWNLOAD_FAILED" }
  );

  assert.deepEqual(calls, [
    [
      "yt-dlp process failed:",
      {
        platform: "YouTube",
        stage: "download",
        stderr: "ERROR: Postprocessing: ffmpeg-location [PATH]\n",
      },
    ],
    [
      "YouTube post-processing diagnostic:",
      { stage: "failed", category: "ffmpeg_unavailable" },
    ],
  ]);
  const logged = JSON.stringify(calls);
  assert.equal(logged.includes(privatePath), false);
  assert.equal(logged.includes(privateUrl), false);
});

test("rejects multiple non-empty printed output lines", async () => {
  await assert.rejects(
    downloadWithStdout("C:\\temp\\workspace\\download-one.mkv\nC:\\temp\\workspace\\download-two.mkv\n"),
    {
      code: "INVALID_MEDIA",
      message: "The downloaded output could not be validated.",
    }
  );
});

test("rejects empty printed output", async () => {
  await assert.rejects(
    downloadWithStdout(" \r\n\t\n"),
    {
      code: "INVALID_MEDIA",
      message: "The downloaded output could not be validated.",
    }
  );
});

test("rejects raw selectors before any process is started", async () => {
  let spawned = false;
  for (const selector of [
    "bestvideo",
    "hls-720p,bestaudio",
    "hls-720p/bestaudio",
    "hls-720p+audio_128/other",
    "format[height>720]",
    "--format",
    "hls-720p bad",
  ]) {
    await assert.rejects(
      downloadMediaFormat(
        `https://www.youtube.com/watch?v=${VIDEO_ID}`,
        selector,
        { directory: "C:\\temp\\workspace" },
        {
          config,
          spawnImpl() {
            spawned = true;
            throw new Error("must not spawn");
          },
        }
      ),
      { code: "INVALID_FORMAT" },
      selector
    );
  }
  assert.equal(spawned, false);
});
