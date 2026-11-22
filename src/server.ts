import { isSpanContextValid, SpanKind, trace } from "@opentelemetry/api";
import { Hono } from "hono";
import pTimeout from "p-timeout";
import { bearerAuth } from "hono/bearer-auth";
import { tbValidator } from "@hono/typebox-validator";
import type { Redis } from "ioredis";
import type { Logger } from "./lib/log";
import { httpFailure, recordFailure } from "./lib/failure";
import { queueError } from "./lib/errors";
import { isSuppressed } from "./lib/suppression";
import { sendBodySchema, type JobData, type LaneName } from "./lib/schema";
import { withE2EBaggage } from "./lib/e2e-baggage";
import { context, propagation, tracer } from "./lib/otel";
import { mailLabels, type MailLabels } from "./lib/correlation";
import { recordEnqueueAccepted, recordSuppressed } from "./lib/metrics";
import { config } from "./lib/config";
import { setMailTraceSampling } from "./lib/trace-sampling";

export type ServerDeps = {
  queue: {
    add: (name: string, data: JobData) => Promise<{ id?: string | number }>;
  };
  store: Pick<Redis, "ping" | "sismember">;
  token: string;
  getLane: (tag?: string) => LaneName;
  log: Pick<typeof Logger, "event">;
};

// Queue-store calls in the request path fail fast rather than holding it open.
export function makeApp({ queue, store, token, getLane, log }: ServerDeps) {
  const app = new Hono();

  app.get("/healthz", (c) => c.text("ok"));
  app.get("/readyz", async (c) => {
    try {
      await pTimeout(store.ping(), {
        milliseconds: 1_000,
        message: "ping timeout",
      });
      return c.text("ok");
    } catch {
      return c.text("queue store down", 503);
    }
  });

  app.post(
    "/send",
    bearerAuth({ token }),
    tbValidator("json", sendBodySchema),
    async (c) => {
      const body = c.req.valid("json");
      const inbound = withE2EBaggage(
        propagation.extract(
          context.active(),
          Object.fromEntries(c.req.raw.headers.entries()),
        ),
      );
      const propagated = trace.getSpanContext(inbound);
      const hasUsableParent =
        propagated !== undefined && isSpanContextValid(propagated);
      return context.with(inbound, () =>
        tracer.startActiveSpan(
          "send.enqueue",
          { kind: SpanKind.SERVER },
          async (span) => {
            if (!hasUsableParent) {
              setMailTraceSampling(
                span,
                body.tag,
                config.TELEMETRY_TRACE_DOMAIN_PREFIX,
              );
            }
            let operation: "suppression.check" | "queue.add" =
              "suppression.check";
            let labels: MailLabels | undefined;
            try {
              const lane = getLane(body.tag);
              labels = mailLabels(lane, body.tag);
              span.setAttributes({
                "mail.lane": labels.lane,
                "mail.app": labels.app,
                "mail.message.kind": labels.messageKind,
              });
              if (
                await pTimeout(isSuppressed(store, body.to), {
                  milliseconds: 1_000,
                  message: "suppression check timeout",
                })
              ) {
                log.event("mail.send.suppressed", {
                  stage: "enqueue",
                  lane,
                  app: labels.app,
                  messageKind: labels.messageKind,
                });
                recordSuppressed(labels, "enqueue");
                return c.text("suppressed", 422);
              }
              operation = "queue.add";
              const carrier: Record<string, string> = {};
              propagation.inject(context.active(), carrier);
              const job = await pTimeout(
                queue.add("send", { ...body, lane, _trace: carrier }),
                { milliseconds: 2_000, message: "enqueue timeout" },
              );
              if (job.id === undefined) throw new Error("missing job id");
              const jobId = String(job.id);
              span.setAttribute("mail.job.id", jobId);
              log.event("mail.enqueue.accepted", {
                jobId,
                lane,
                app: labels.app,
                messageKind: labels.messageKind,
              });
              recordEnqueueAccepted(labels);
              return c.json({ queued: true, jobId });
            } catch (err) {
              const failure = queueError(operation, err);
              recordFailure(span, failure);
              const response = httpFailure(failure, log, labels ?? {});
              return c.text(response.message, response.status);
            } finally {
              span.end();
            }
          },
        ),
      );
    },
  );

  // Reserved for per-ESP verified bounce/complaint ingress.
  app.post("/webhooks/:esp", (c) => c.json({ ok: true }));
  return app;
}
