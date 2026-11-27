require("dotenv").config();

const { loadWorkerConfig } = require("./utils/localConfig");
const { createWorkerApp } = require("./workerServer");

const config = loadWorkerConfig();
const { app, service } = createWorkerApp({ config });
const server = app.listen(config.workerPort, "127.0.0.1", () => {
  console.log(`Downly local worker listening on 127.0.0.1:${config.workerPort}`);
  void service.expireJobs().catch(() => {
    console.error("Local worker workspace cleanup failed.");
  });
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  await service.shutdown();
  server.close();
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
