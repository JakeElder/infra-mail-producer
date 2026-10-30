import { SpanKind } from "@opentelemetry/api";
import { Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Logger } from "./lib/log";
import { logFailure, recordFailure } from "./lib/failure";
import {
  AppError,
  ErrorCode,
  errorClass,
  jobError,
  smtpError,
} from "./lib/errors";
import type { valkeyConnection } from "./lib/queue";
import { lanes, sendLaneMail } from "./lib/lanes";
import { isSuppressed } from "./lib/suppression";
import type { JobData, LaneName } from "./lib/schema";
import { context, propagation, tracer } from "./lib/otel";

export type WorkerDeps = {
  connection: ReturnType<typeof valkeyConnection>;
  store: Pick<Redis, "sismember">;
  log: Pick<typeof Logger, "event">;
};

const correlationHeader = (
  lane: LaneName,
  tag?: string,
): { headers?: Record<string, string> } => {
  if (!tag) return {};
  if (lane === "mailpace") return { headers: { "X-MailPace-Tags": tag } };
  if (lane === "maileroo") return { headers: { "X-Tag-correlation": tag } };
  return {};
};

export function makeWorker({ connection, store, log }: WorkerDeps) {
  const worker = new Worker<JobData>(
    "mail",
    async (job) => {
      const { lane, to, subject, html, tag, _trace } = job.data;
      const jobId = String(job.id);
      const attempt = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts ?? 1;
      const carried = propagation.extract(context.active(), _trace ?? {});
      return context.with(carried, () =>
        tracer.startActiveSpan(
          "send.process",
          { kind: SpanKind.CONSUMER },
          async (span) => {
            span.setAttribute("mail.job.id", jobId);
            span.setAttribute("mail.lane", lane);
            span.setAttribute("mail.attempt", attempt);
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
              await tracer.startActiveSpan(
                "smtp.send",
                { kind: SpanKind.CLIENT },
                async (inner) => {
                  try {
                    const info = await sendLaneMail(lane, {
                      from: lanes[lane].from,
                      replyTo: lanes[lane].replyTo,
                      to,
                      subject,
                      html,
                      ...correlationHeader(lane, tag),
                    });
                    log.event("mail.send.sent", {
                      jobId,
                      lane,
                      messageId: info.messageId,
                      attempt,
                    });
                  } catch (err) {
                    const failure = smtpError(err);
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
    { connection, concurrency: 5 },
  );

  worker.on("error", (err) => {
    log.event("mail.worker.failed", {
      err: "WORKER_ERROR",
      cause: errorClass(err),
    });
  });

  return worker;
}
