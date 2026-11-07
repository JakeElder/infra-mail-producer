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

// attempts>1 makes at-least-once real. Completed history is bounded by age
// and count because noeviction turns unbounded retention into write failures.
export function makeQueue(connection: ReturnType<typeof valkeyConnection>) {
  return new Queue<JobData>("mail", {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 5_000 },
      removeOnComplete: { age: 3_600, count: 1_000 },
      removeOnFail: { age: 7 * 86_400 },
    },
  });
}
