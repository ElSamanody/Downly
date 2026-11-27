require("dotenv").config();

const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { requireWorkerToken } = require("./utils/localConfig");

const sourceDirectory = __dirname;
const env = {
  ...process.env,
  API_HOST: "127.0.0.1",
  WORKER_AUTH_TOKEN:
    process.env.WORKER_AUTH_TOKEN || crypto.randomBytes(32).toString("hex"),
};
requireWorkerToken(env.WORKER_AUTH_TOKEN);

const children = [
  spawn(process.execPath, [path.join(sourceDirectory, "worker.js")], {
    cwd: path.dirname(sourceDirectory),
    env,
    shell: false,
    windowsHide: true,
    stdio: "inherit",
  }),
  spawn(process.execPath, [path.join(sourceDirectory, "server.js")], {
    cwd: path.dirname(sourceDirectory),
    env,
    shell: false,
    windowsHide: true,
    stdio: "inherit",
  }),
];

let stopping = false;
function stop() {
  if (stopping) {
    return;
  }
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  }
}

for (const child of children) {
  child.once("error", (error) => {
    console.error(`Local development process failed to start: ${error.code || "SPAWN_ERROR"}`);
    stop();
    process.exitCode = 1;
  });
  child.once("exit", (code) => {
    if (!stopping) {
      process.exitCode = code || 0;
      stop();
    }
  });
}

process.once("SIGINT", stop);
process.once("SIGTERM", stop);
