import { isSpanContextValid, SpanKind, trace } from "@opentelemetry/api";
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
} from "./lib/errors";
import type { valkeyConnection } from "./lib/queue";
import { sendLaneMail } from "./lib/lanes";
import { isSuppressed } from "./lib/suppression";
import type { JobData } from "./lib/schema";
import { withE2EBaggage } from "./lib/e2e-baggage";
import { context, propagation, tracer } from "./lib/otel";
import { mailLabels } from "./lib/correlation";
import { setMailTraceSampling } from "./lib/trace-sampling";
import {
  recordQueueDelay,
  recordSendAttempt,
  recordSendDuration,
  recordSuppressed,
} from "./lib/metrics";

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
      const propagated = trace.getSpanContext(carried);
      const hasUsableParent =
        propagated !== undefined && isSpanContextValid(propagated);
      const queueDelayMs = enqueueToProcessDelayMs(job);
      const labels = mailLabels(lane, tag);
      recordQueueDelay(labels, queueDelayMs);
      let providerAttempted = false;
      return context.with(carried, () =>
        tracer.startActiveSpan(
          "send.process",
          { kind: SpanKind.CONSUMER },
          async (span) => {
            if (!hasUsableParent) {
              setMailTraceSampling(
                span,
                tag,
                config.TELEMETRY_TRACE_DOMAIN_PREFIX,
              );
            }
            span.setAttribute("mail.job.id", jobId);
            span.setAttributes({
              "mail.lane": lane,
              "mail.app": labels.app,
              "mail.message.kind": labels.messageKind,
            });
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
                  app: labels.app,
                  messageKind: labels.messageKind,
                });
                recordSuppressed(labels, "process");
                return;
              }
              providerAttempted = true;
              const sendStartedAt = performance.now();
              let sendResult: "sent" | "error" = "sent";
              await tracer.startActiveSpan(
                "http.send",
                { kind: SpanKind.CLIENT },
                async (inner) => {
                  inner.setAttributes({
                    "mail.lane": lane,
                    "mail.app": labels.app,
                    "mail.message.kind": labels.messageKind,
                  });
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
                      app: labels.app,
                      messageKind: labels.messageKind,
                    });
                    recordSendAttempt(labels, "sent");
                  } catch (err) {
                    sendResult = "error";
                    const failure = httpError(err);
                    recordFailure(inner, failure);
                    throw failure;
                  } finally {
                    recordSendDuration(
                      labels,
                      performance.now() - sendStartedAt,
                      sendResult,
                    );
                    inner.end();
                  }
                },
              );
            } catch (err) {
              const failure = jobError(err);
              if (providerAttempted) {
                recordSendAttempt(
                  labels,
                  attempt < maxAttempts ? "retry" : "failed",
                );
              }
              recordFailure(span, failure);
              logFailure(
                failure,
                {
                  jobId,
                  lane,
                  attempt,
                  maxAttempts,
                  willRetry: attempt < maxAttempts,
                  app: labels.app,
                  messageKind: labels.messageKind,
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
