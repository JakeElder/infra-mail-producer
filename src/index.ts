import { Redis } from "ioredis";
import { pino } from "pino";
import { config } from "./lib/config";
import { redisConnection, makeQueue } from "./lib/queue";
import { makeApp } from "./server";
import { makeWorker } from "./worker";

// Composition root: every dependency is built here and injected; modules
// below are pure and take their deps.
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
