import { createRequire } from "node:module";
import { config } from "./lib/config";
import { errorClass } from "./lib/errors";
import { Logger } from "./lib/log";
import { valkeyConnection, makeQueue } from "./lib/queue";
import {
  createLaneRuntimeConfig,
  watchRuntimeConfigChanges,
} from "./lib/runtime-config";
import { makeApp } from "./server";
import { makeWorker } from "./worker";
import { selectLane } from "./lib/routing";
import { applicationForTag } from "./lib/applications";
import { registerQueueMetrics } from "./lib/metrics";
import { shutdownTelemetry } from "./instrument";

// ioredis loads through require so the otel patch sees the real CJS module.
const { Redis } = createRequire(import.meta.url)(
  "ioredis",
) as typeof import("ioredis");

const runtimeConfig = createLaneRuntimeConfig(config, Logger);
await runtimeConfig.start();
Logger.event("runtime.config.initialized", {
  values: runtimeConfig.get(),
});
watchRuntimeConfigChanges(runtimeConfig, ({ diff }) => {
  Logger.event("runtime.config.changed", { diff });
});

const connection = valkeyConnection(config.VALKEY_URL);
const queue = makeQueue(connection);
registerQueueMetrics(queue);
const store = new Redis(config.VALKEY_URL);
const log = Logger;
const app = makeApp({
  queue,
  store,
  token: config.BEARER_AUTH_TOKEN,
  getLane: (tag) =>
    selectLane(
      runtimeConfig.get("mail-lane"),
      Math.random,
      applicationForTag(tag).lanes,
    ),
  log,
});
const server = Bun.serve({ port: config.PORT, fetch: app.fetch });
const worker = makeWorker({ connection, store, log });

queue.on("error", (err) => {
  Logger.event("valkey.connection.failed", {
    err: "VALKEY_ERROR",
    cause: errorClass(err),
    stage: "queue",
  });
});
store.on("error", (err) => {
  Logger.event("valkey.connection.failed", {
    err: "VALKEY_ERROR",
    cause: errorClass(err),
    stage: "store",
  });
});

let shuttingDown = false;
const shutdown = async (): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  let failed = false;
  const timeout = setTimeout(() => {
    Logger.event("process.shutdown.failed", {
      err: "SHUTDOWN_TIMEOUT",
      stage: "timeout",
      cause: "TimeoutError",
    });
    process.exit(1);
  }, 10_000);
  const stage = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      failed = true;
      Logger.event("process.shutdown.failed", {
        err: "SHUTDOWN_FAILED",
        stage: name,
        cause: errorClass(err),
      });
    }
  };
  // Intake stops first; telemetry stays alive until every resource closes.
  await stage("http", () => server.stop());
  await stage("queue", () => queue.close());
  await stage("worker", () => worker.close());
  await stage("runtime-config", () => runtimeConfig.close());
  await stage("valkey", async () => {
    await store.quit();
  });
  await stage("logger", () => Logger.flush());
  await stage("otel", shutdownTelemetry);
  clearTimeout(timeout);
  process.exit(failed ? 1 : 0);
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());

Logger.info({ port: config.PORT }, "infra-mail-producer up");
