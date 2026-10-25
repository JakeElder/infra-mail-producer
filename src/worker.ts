import { Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { redisConnection } from "./lib/queue";
import { lanes } from "./lib/lanes";
import { isSuppressed } from "./lib/suppression";
import type { SendBody } from "./lib/schema";

export type WorkerDeps = {
  connection: ReturnType<typeof redisConnection>;
  store: Pick<Redis, "sismember">;
  log: Pick<Logger, "info" | "error">;
};

export function makeWorker({ connection, store, log }: WorkerDeps) {
  const worker = new Worker<SendBody>(
    "mail",
    async (job) => {
      const { lane, to, subject, html, tag } = job.data;
      // a bounce landing between enqueue and process must not send
      if (await isSuppressed(store, to)) return;
      const info = await lanes[lane].transport.sendMail({
        from: lanes[lane].from,
        replyTo: lanes[lane].replyTo,
        to,
        subject,
        html,
        // MailPace tags ride as an SMTP header and echo back on webhooks
        ...(tag ? { headers: { "X-MailPace-Tags": tag } } : {}),
      });
      // messageId is the layer-12 trace link - webhook events carry it
      log.info({ lane, to, messageId: info.messageId }, "sent");
    },
    { connection, concurrency: 5 },
  );

  worker.on("failed", (job, err) =>
    log.error(
      { err, jobId: job?.id, attemptsMade: job?.attemptsMade },
      "job failed",
    ),
  );

  return worker;
}
