import { createRequire } from "node:module";
import { pino } from "pino";
import { config } from "./lib/config";
import { redisConnection, makeQueue } from "./lib/queue";
import { makeApp } from "./server";
import { makeWorker } from "./worker";

// ioredis loads via require so the otel ioredis instrumentation patches it:
// an ESM import of a CJS package bypasses the loader hook on both bun and
// node. bullmq's internal ioredis is CJS-required by bullmq, already patched.
const { Redis } = createRequire(import.meta.url)(
  "ioredis",
) as typeof import("ioredis");

// Composition root: every dependency is built here and injected; modules
// below are pure and take their deps. Tracing boots via --preload
// (src/instrument.ts), not here.
const log = pino();
const connection = redisConnection(config.REDIS_URL);
const queue = makeQueue(connection);
const store = new Redis(config.REDIS_URL);

const app = makeApp({ queue, store, token: config.MAILER_TOKEN, log });
const server = Bun.serve({ port: config.PORT, fetch: app.fetch });

const worker = makeWorker({ connection, store, log });

process.on("SIGTERM", async () => {
  // drain in-flight sends; a rollout must not SIGKILL mid-SMTP
  await worker.close();
  server.stop();
  process.exit(0);
});

log.info({ port: config.PORT }, "infra-mail-producer up");
