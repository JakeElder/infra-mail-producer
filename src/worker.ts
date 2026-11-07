import { SpanKind } from "@opentelemetry/api";
import { Worker } from "bullmq";
import { config } from "./lib/config";
import type { Redis } from "ioredis";
import type { Logger } from "./lib/log";
import { logFailure, recordFailure } from "./lib/failure";
import {
  AppError,
  ErrorCode,
  errorClass,
  httpError,
  jobError,
  smtpError,
} from "./lib/errors";
import type { valkeyConnection } from "./lib/queue";
import { sendLaneMail } from "./lib/lanes";
import { isSuppressed } from "./lib/suppression";
import type { JobData } from "./lib/schema";
import { withE2EBaggage } from "./lib/e2e-baggage";
import { context, propagation, tracer } from "./lib/otel";

// job.timestamp is set at add(); processedOn when moveToActive locks the job,
// so their delta is the enqueue-to-process wait. processedOn re-stamps each
// attempt, so retries measure against the original enqueue.
export function enqueueToProcessDelayMs(
  job: { timestamp: number; processedOn?: number },
  now: () => number = Date.now,
): number {
  return Math.max(0, (job.processedOn ?? now()) - job.timestamp);
}

export type WorkerDeps = {
  connection: ReturnType<typeof valkeyConnection>;
  store: Pick<Redis, "sismember">;
  log: Pick<typeof Logger, "event">;
};

export function makeWorker({ connection, store, log }: WorkerDeps) {
  const worker = new Worker<JobData>(
    "mail",
    async (job) => {
      const { lane, to, subject, html, tag, _trace } = job.data;
      const jobId = String(job.id);
      const attempt = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts ?? 1;
      const carried = withE2EBaggage(
        propagation.extract(context.active(), _trace ?? {}),
      );
      const queueDelayMs = enqueueToProcessDelayMs(job);
      return context.with(carried, () =>
        tracer.startActiveSpan(
          "send.process",
          { kind: SpanKind.CONSUMER },
          async (span) => {
            span.setAttribute("mail.job.id", jobId);
            span.setAttribute("mail.lane", lane);
            span.setAttribute("mail.attempt", attempt);
            span.setAttribute("mail.queue.delay_ms", queueDelayMs);
            try {
              // A bounce landing between enqueue and process must not send.
              let suppressed: boolean;
              try {
                suppressed = await isSuppressed(store, to);
              } catch (err) {
                throw new AppError(ErrorCode.WORKER_SUPPRESSION_FAILED, {
                  cause: errorClass(err),
                });
              }
              if (suppressed) {
                log.event("mail.send.suppressed", {
                  stage: "process",
                  lane,
                  jobId,
                  attempt,
                });
                return;
              }
              const http = lane !== "king" && config.DELIVERY_METHOD === "http";
              await tracer.startActiveSpan(
                http ? "http.send" : "smtp.send",
                { kind: SpanKind.CLIENT },
                async (inner) => {
                  try {
                    const info = await sendLaneMail(lane, {
                      jobId,
                      to,
                      subject,
                      html,
                      ...(tag ? { tag } : {}),
                    });
                    log.event("mail.send.sent", {
                      jobId,
                      lane,
                      messageId: info.messageId,
                      attempt,
                      queueDelayMs,
                    });
                  } catch (err) {
                    const failure = http ? httpError(err) : smtpError(err);
                    recordFailure(inner, failure);
                    throw failure;
                  } finally {
                    inner.end();
                  }
                },
              );
            } catch (err) {
              const failure = jobError(err);
              recordFailure(span, failure);
              logFailure(
                failure,
                {
                  jobId,
                  lane,
                  attempt,
                  maxAttempts,
                  willRetry: attempt < maxAttempts,
                },
                log,
              );
              throw failure;
            } finally {
              span.end();
            }
          },
        ),
      );
    },
    { connection, concurrency: config.WORKER_CONCURRENCY },
  );

  worker.on("error", (err) => {
    log.event("mail.worker.failed", {
      err: "WORKER_ERROR",
      cause: errorClass(err),
    });
  });

  return worker;
}
