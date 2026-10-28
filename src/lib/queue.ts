import { Queue } from "bullmq";
import type { JobData } from "./schema";

// maxRetriesPerRequest: null - the ioredis default crash-loops workers
// through any queue-store restart. Only host/port/password are parsed: the
// provisioned Valkey is plain tcp + requirepass (roles/valkey-mailer).
export function valkeyConnection(valkeyUrl: string) {
  const url = new URL(valkeyUrl);
  return {
    host: url.hostname,
    port: Number(url.port) || 6379,
    password: decodeURIComponent(url.password),
    maxRetriesPerRequest: null,
  };
}

// attempts>1 makes at-least-once real; retention bounds job history so the
// noeviction Valkey cannot fill with it.
export function makeQueue(connection: ReturnType<typeof valkeyConnection>) {
  return new Queue<JobData>("mail", {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 5_000 },
      removeOnComplete: { age: 86_400 },
      removeOnFail: { age: 7 * 86_400 },
    },
  });
}
