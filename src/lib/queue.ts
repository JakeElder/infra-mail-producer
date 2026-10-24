import { Queue } from "bullmq";
import type { SendBody } from "./schema";

// maxRetriesPerRequest: null - the ioredis default crash-loops workers
// through any redis restart. Only host/port/password are parsed: the
// provisioned redis is plain tcp + requirepass (roles/redis-mailer).
export function redisConnection(redisUrl: string) {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: Number(url.port) || 6379,
    password: decodeURIComponent(url.password),
    maxRetriesPerRequest: null,
  };
}

// attempts>1 makes at-least-once real; retention bounds job history so the
// noeviction redis cannot fill with it.
export function makeQueue(connection: ReturnType<typeof redisConnection>) {
  return new Queue<SendBody>("mail", {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 5_000 },
      removeOnComplete: { age: 86_400 },
      removeOnFail: { age: 7 * 86_400 },
    },
  });
}
