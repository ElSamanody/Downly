const test = require("node:test");
const assert = require("node:assert/strict");
const dns = require("node:dns").promises;
const nativeFs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const { fetchDirectMedia } = require("../src/services/sourceFetchService");
const { MediaError } = require("../src/utils/mediaErrors");

async function createDestination(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-fetch-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return path.join(directory, "source.media");
}

function installHttpMock(t, handler, transport = http) {
  const requests = [];
  t.mock.method(transport, "request", (options, callback) => {
    const request = new EventEmitter();
    request.setTimeout = (_timeout, callbackFn) => {
      request.timeoutCallback = callbackFn;
    };
    request.destroy = (error) => {
      if (error) {
        process.nextTick(() => request.emit("error", error));
      }
    };
    request.end = () => {
      handler({ options, callback, request, index: requests.length });
    };
    requests.push({ options, request });
    return request;
  });
  return requests;
}

function respond(callback, { status = 200, headers = {}, body = "" } = {}) {
  const response = new PassThrough();
  response.statusCode = status;
  response.headers = headers;
  callback(response);
  if (body && !response.destroyed) {
    setImmediate(() => {
      if (!response.destroyed) {
        response.end(body);
      }
    });
  }
  return response;
}

function resolvePublic(input) {
  const url = new URL(input);
  return {
    url,
    hostname: url.hostname,
    address: "8.8.8.8",
    family: 4,
  };
}

test("streams downloads, counts bytes without trusting Content-Length, and rejects oversize files", async (t) => {
  for (const headers of [{}, { "content-length": "1" }]) {
    const destination = await createDestination(t);
    installHttpMock(t, ({ callback }) => {
      respond(callback, { headers, body: "123456" });
    });

    await assert.rejects(
      fetchDirectMedia("http://8.8.8.8/media", destination, () => {}, {
        maxBytes: 5,
        resolveUrl: resolvePublic,
      }),
      (error) => error instanceof MediaError && error.code === "FILE_TOO_LARGE"
    );
    await assert.rejects(fs.stat(destination), { code: "ENOENT" });
    t.mock.restoreAll();
  }
});

test("rejects oversized Content-Length before writing and rejects HTML/encoded responses", async (t) => {
  const cases = [
    {
      headers: { "content-length": "6" },
      body: "ignored",
      code: "FILE_TOO_LARGE",
      maxBytes: 5,
    },
    {
      headers: { "content-type": "text/html" },
      body: "",
      code: "HTML_SOURCE",
    },
    {
      headers: { "content-encoding": "gzip" },
      body: "",
      code: "DOWNLOAD_FAILED",
    },
    {
      headers: {},
      body: "<!doctype html><html></html>",
      code: "HTML_SOURCE",
    },
  ];

  for (const item of cases) {
    const destination = await createDestination(t);
    installHttpMock(t, ({ callback }) => {
      respond(callback, { headers: item.headers, body: item.body });
    });
    await assert.rejects(
      fetchDirectMedia("http://8.8.8.8/media", destination, () => {}, {
        maxBytes: item.maxBytes,
        resolveUrl: resolvePublic,
      }),
      (error) => error instanceof MediaError && error.code === item.code
    );
    await assert.rejects(fs.stat(destination), { code: "ENOENT" });
    t.mock.restoreAll();
  }
});

test("preserves a pre-existing destination when the request fails before opening its output", async (t) => {
  const destination = await createDestination(t);
  const existingContents = Buffer.from("existing output");
  await fs.writeFile(destination, existingContents);
  installHttpMock(t, ({ callback }) => {
    respond(callback, { status: 404 });
  });

  await assert.rejects(
    fetchDirectMedia("http://8.8.8.8/missing", destination, () => {}, {
      resolveUrl: resolvePublic,
    }),
    (error) => error instanceof MediaError && error.code === "DOWNLOAD_FAILED"
  );
  assert.deepEqual(await fs.readFile(destination), existingContents);
});

test("removes a partial file when the response errors before the output stream opens", async (t) => {
  const destination = await createDestination(t);
  const originalCreateWriteStream = nativeFs.createWriteStream;
  const events = [];
  t.mock.method(nativeFs, "createWriteStream", (...args) => {
    const output = originalCreateWriteStream(...args);
    output.once("open", () => events.push("output-open"));
    return output;
  });
  installHttpMock(t, ({ callback }) => {
    const response = new PassThrough();
    response.statusCode = 200;
    response.headers = {};
    response.once("error", () => events.push("response-error"));
    callback(response);
    response.destroy(new Error("immediate response failure"));
  });

  await assert.rejects(
    fetchDirectMedia("http://8.8.8.8/interrupted", destination, () => {}, {
      resolveUrl: resolvePublic,
    }),
    (error) => error instanceof MediaError && error.code === "DOWNLOAD_FAILED"
  );
  assert.deepEqual(events.slice(0, 2), ["response-error", "output-open"]);
  await assert.rejects(fs.stat(destination), { code: "ENOENT" });
});

test("an exclusive-open failure cannot remove another invocation's active output", async (t) => {
  const destination = await createDestination(t);
  const originalCreateWriteStream = nativeFs.createWriteStream;
  const originalRm = nativeFs.promises.rm;
  let signalOutputOpen;
  let responseForFirstRequest;
  let cleanupCalls = 0;
  const outputOpen = new Promise((resolve) => {
    signalOutputOpen = resolve;
  });
  let responseCount = 0;
  t.mock.method(nativeFs, "createWriteStream", (...args) => {
    const output = originalCreateWriteStream(...args);
    output.once("open", signalOutputOpen);
    return output;
  });
  t.mock.method(nativeFs.promises, "rm", (...args) => {
    cleanupCalls += 1;
    return originalRm.apply(nativeFs.promises, args);
  });
  installHttpMock(t, ({ callback }) => {
    responseCount += 1;
    if (responseCount === 1) {
      responseForFirstRequest = respond(callback);
    } else {
      respond(callback, { body: "second invocation" });
    }
  });

  const firstRequest = fetchDirectMedia("http://8.8.8.8/first", destination, () => {}, {
    resolveUrl: resolvePublic,
  });
  await outputOpen;
  const secondRequest = fetchDirectMedia("http://8.8.8.8/second", destination, () => {}, {
    resolveUrl: resolvePublic,
  });

  await assert.rejects(
    secondRequest,
    (error) => error instanceof MediaError && error.code === "DOWNLOAD_FAILED"
  );
  responseForFirstRequest.end("first invocation");
  await firstRequest;

  assert.equal(cleanupCalls, 0);
  assert.deepEqual(await fs.readFile(destination), Buffer.from("first invocation"));
  t.mock.restoreAll();
});

test("logs cleanup failure safely and preserves the original download error", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "downly-fetch-test-"));
  const destination = path.join(directory, "source.media");
  const originalRm = nativeFs.promises.rm;
  let cleanupAttempted = false;
  t.after(() => originalRm.call(nativeFs.promises, directory, { recursive: true, force: true }));

  t.mock.method(nativeFs.promises, "rm", async () => {
    cleanupAttempted = true;
    throw new Error("simulated cleanup failure");
  });
  t.mock.method(console, "error", () => {
    throw new Error("simulated logging failure");
  });
  let signalOutputOpen;
  const outputOpen = new Promise((resolve) => {
    signalOutputOpen = resolve;
  });
  const originalCreateWriteStream = nativeFs.createWriteStream;
  t.mock.method(nativeFs, "createWriteStream", (...args) => {
    const output = originalCreateWriteStream(...args);
    output.once("open", signalOutputOpen);
    return output;
  });
  installHttpMock(t, ({ callback }) => {
    const response = respond(callback);
    outputOpen.then(() => response.end("oversized"));
  });
  const download = fetchDirectMedia("http://8.8.8.8/large", destination, () => {}, {
    maxBytes: 2,
    resolveUrl: resolvePublic,
  });
  await outputOpen;

  await assert.rejects(
    download,
    (error) => error instanceof MediaError && error.code === "FILE_TOO_LARGE"
  );
  assert.equal(cleanupAttempted, true);
  assert.equal((await fs.stat(destination)).isFile(), true);
  t.mock.restoreAll();
});

test("detects HTML prefixes within the sniffed bytes and accepts ordinary media data", async (t) => {
  const htmlPrefixes = [
    "\uFEFF<html>",
    " \n\t<!doctype html>",
    "<!-- a comment --><html>",
    "<!-- first --><!-- second --><head>",
    "<?xml version=\"1.0\"?><html>",
    "\uFEFF <!-- comment --> <?xml version=\"1.0\"?><body>",
  ];

  for (const prefix of htmlPrefixes) {
    const destination = await createDestination(t);
    installHttpMock(t, ({ callback }) => {
      respond(callback, { body: `${prefix}not media` });
    });
    await assert.rejects(
      fetchDirectMedia("http://8.8.8.8/page", destination, () => {}, {
        resolveUrl: resolvePublic,
      }),
      (error) => error instanceof MediaError && error.code === "HTML_SOURCE"
    );
    await assert.rejects(fs.stat(destination), { code: "ENOENT" });
    t.mock.restoreAll();
  }

  const mediaDestination = await createDestination(t);
  const mediaBytes = Buffer.from("ID3\x04\x00\x00audio data");
  installHttpMock(t, ({ callback }) => {
    respond(callback, { body: mediaBytes });
  });
  await fetchDirectMedia("http://8.8.8.8/audio", mediaDestination, () => {}, {
    resolveUrl: resolvePublic,
  });
  assert.deepEqual(await fs.readFile(mediaDestination), mediaBytes);
});

test("removes partial files on interrupted responses and progress callback exceptions", async (t) => {
  for (const failProgress of [false, true]) {
    const destination = await createDestination(t);
    installHttpMock(t, ({ callback }) => {
      const response = new PassThrough();
      response.statusCode = 200;
      response.headers = {};
      callback(response);
      response.write("partial");
      setImmediate(() => {
        if (failProgress) {
          response.end("bytes");
        } else {
          response.destroy(new Error("simulated network interruption"));
        }
      });
    });

    await assert.rejects(
      fetchDirectMedia(
        "http://8.8.8.8/media",
        destination,
        () => {
          if (failProgress) {
            throw new Error("progress observer failed");
          }
        },
        { resolveUrl: resolvePublic }
      ),
      failProgress
        ? (error) => error.code === "PROGRESS_CALLBACK_FAILED"
        : undefined
    );
    await assert.rejects(fs.stat(destination), { code: "ENOENT" });
    t.mock.restoreAll();
  }
});

test("validates redirect targets and enforces the redirect limit", async (t) => {
  const destination = await createDestination(t);
  const calls = installHttpMock(t, ({ callback }) => {
    respond(callback, {
      status: 302,
      headers: { location: "http://127.0.0.1/private" },
    });
  });
  await assert.rejects(
    fetchDirectMedia("http://8.8.8.8/start", destination),
    (error) => error.code === "UNSAFE_URL"
  );
  assert.equal(calls.length, 1);
  t.mock.restoreAll();

  const redirectDestination = await createDestination(t);
  const redirectCalls = installHttpMock(t, ({ callback, index }) => {
    respond(callback, {
      status: 302,
      headers: { location: `http://8.8.8.8/redirect-${index + 1}` },
    });
  });
  await assert.rejects(
    fetchDirectMedia("http://8.8.8.8/start", redirectDestination),
    (error) => error instanceof MediaError && error.code === "TOO_MANY_REDIRECTS"
  );
  assert.equal(redirectCalls.length, 6);
});

test("pins the checked DNS address and keeps TLS hostname verification/SNI", async (t) => {
  let dnsCalls = 0;
  t.mock.method(dns, "lookup", async () => {
    dnsCalls += 1;
    return [
      { address: "8.8.8.8", family: 4 },
      { address: "1.1.1.1", family: 4 },
    ];
  });
  let observedOptions;
  installHttpMock(
    t,
    ({ options, callback }) => {
      observedOptions = options;
      options.lookup(options.hostname, { all: true }, (error, addresses) => {
        assert.ifError(error);
        assert.deepEqual(addresses, [{ address: "8.8.8.8", family: 4 }]);
      });
      respond(callback, { body: "media bytes" });
    },
    https
  );

  const destination = await createDestination(t);
  await fetchDirectMedia("https://media.test/video", destination);
  assert.equal(observedOptions.hostname, "media.test");
  assert.equal(observedOptions.servername, "media.test");
  assert.equal(observedOptions.rejectUnauthorized, true);
  assert.equal(observedOptions.agent, false);
  assert.equal(dnsCalls, 1);
  assert.deepEqual(await fs.readFile(destination), Buffer.from("media bytes"));
});

test("fails safely on overall and socket timeouts", async (t) => {
  const destination = await createDestination(t);
  installHttpMock(t, ({ request }) => {
    request.timeoutCallback();
  });
  await assert.rejects(
    fetchDirectMedia("http://8.8.8.8/slow", destination, () => {}, {
      socketTimeoutMs: 1,
      resolveUrl: resolvePublic,
    }),
    (error) => error instanceof MediaError && error.code === "DOWNLOAD_TIMEOUT"
  );
  await assert.rejects(fs.stat(destination), { code: "ENOENT" });

  const interruptedDestination = await createDestination(t);
  installHttpMock(t, ({ request, callback }) => {
    const response = new PassThrough();
    response.statusCode = 200;
    response.headers = {};
    callback(response);
    response.write("partial");
    request.timeoutCallback();
  });
  await assert.rejects(
    fetchDirectMedia("http://8.8.8.8/slow", interruptedDestination, () => {}, {
      socketTimeoutMs: 1,
      resolveUrl: resolvePublic,
    }),
    (error) => error instanceof MediaError && error.code === "DOWNLOAD_TIMEOUT"
  );
  await assert.rejects(fs.stat(interruptedDestination), { code: "ENOENT" });

  const overallDestination = await createDestination(t);
  installHttpMock(t, () => {});
  await assert.rejects(
    fetchDirectMedia("http://8.8.8.8/slow", overallDestination, () => {}, {
      downloadTimeoutMs: 5,
      resolveUrl: resolvePublic,
    }),
    (error) => error instanceof MediaError && error.code === "DOWNLOAD_TIMEOUT"
  );
  await assert.rejects(fs.stat(overallDestination), { code: "ENOENT" });
});

test("bounds a never-settling resolver and ignores its late result", async (t) => {
  const destination = await createDestination(t);
  let resolveLate;
  let requestCount = 0;
  const lateResult = new Promise((resolve) => {
    resolveLate = resolve;
  });
  installHttpMock(t, () => {
    requestCount += 1;
  });

  await assert.rejects(
    fetchDirectMedia("http://8.8.8.8/slow-dns", destination, () => {}, {
      downloadTimeoutMs: 20,
      resolveUrl: () => lateResult,
    }),
    (error) => error instanceof MediaError && error.code === "DOWNLOAD_TIMEOUT"
  );
  resolveLate(resolvePublic("http://8.8.8.8/slow-dns"));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(requestCount, 0);
  await assert.rejects(fs.stat(destination), { code: "ENOENT" });
});

test("applies the overall deadline while resolving a redirect destination", async (t) => {
  const destination = await createDestination(t);
  let resolveRedirect;
  let resolveCalls = 0;
  const redirectResolution = new Promise((resolve) => {
    resolveRedirect = resolve;
  });
  let signalRedirectResolution;
  const redirectResolutionStarted = new Promise((resolve) => {
    signalRedirectResolution = resolve;
  });
  const requests = installHttpMock(t, ({ callback }) => {
    respond(callback, {
      status: 302,
      headers: { location: "http://8.8.8.8/redirected" },
    });
  });

  const download = fetchDirectMedia("http://8.8.8.8/start", destination, () => {}, {
    downloadTimeoutMs: 100,
    resolveUrl: (input) => {
      resolveCalls += 1;
      if (resolveCalls === 1) {
        return resolvePublic(input);
      }
      signalRedirectResolution();
      return redirectResolution;
    },
  });
  await redirectResolutionStarted;
  await assert.rejects(
    download,
    (error) => error instanceof MediaError && error.code === "DOWNLOAD_TIMEOUT"
  );
  resolveRedirect(resolvePublic("http://8.8.8.8/redirected"));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(resolveCalls, 2);
  assert.equal(requests.length, 1);
  await assert.rejects(fs.stat(destination), { code: "ENOENT" });
});
