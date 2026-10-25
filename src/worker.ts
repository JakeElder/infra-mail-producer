import { SpanStatusCode, SpanKind } from "@opentelemetry/api";
import { Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { redisConnection } from "./lib/queue";
import { lanes } from "./lib/lanes";
import { isSuppressed } from "./lib/suppression";
import type { JobData } from "./lib/schema";
import { context, propagation, tracer } from "./lib/otel";

export type WorkerDeps = {
  connection: ReturnType<typeof redisConnection>;
  store: Pick<Redis, "sismember">;
  log: Pick<Logger, "info" | "error">;
};

export function makeWorker({ connection, store, log }: WorkerDeps) {
  const worker = new Worker<JobData>(
    "mail",
    async (job) => {
      const { lane, to, subject, html, tag, _trace } = job.data;
      // continue the trace the enqueue stamped into the job payload
      const carried = propagation.extract(context.active(), _trace ?? {});
      return context.with(carried, () =>
        tracer.startActiveSpan(
          "send.process",
          { kind: SpanKind.CONSUMER },
          async (span) => {
            try {
              // a bounce landing between enqueue and process must not send
              if (await isSuppressed(store, to)) return;
              await tracer.startActiveSpan(
                "smtp.send",
                { kind: SpanKind.CLIENT },
                async (inner) => {
                  try {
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
                  } finally {
                    inner.end();
                  }
                },
              );
            } catch (err) {
              span.recordException(err as Error);
              span.setStatus({ code: SpanStatusCode.ERROR });
              throw err;
            } finally {
              span.end();
            }
          },
        ),
      );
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
