import { SpanStatusCode, SpanKind } from "@opentelemetry/api";
import { Hono } from "hono";
import pTimeout from "p-timeout";
import { bearerAuth } from "hono/bearer-auth";
import { tbValidator } from "@hono/typebox-validator";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { isSuppressed } from "./lib/suppression";
import { sendBodySchema, type JobData, type SendBody } from "./lib/schema";
import { context, propagation, tracer } from "./lib/otel";

// Structural minimums: fakes in tests satisfy these without casts
export type ServerDeps = {
  queue: { add: (name: string, data: JobData) => Promise<unknown> };
  store: Pick<Redis, "ping" | "sismember">;
  token: string;
  log: Pick<Logger, "error">;
};

// ioredis retries a dead host forever; every redis call in the request path
// fails fast instead of holding the request open.
export function makeApp({ queue, store, token, log }: ServerDeps) {
  const app = new Hono();

  // liveness is trivial by design; readiness must prove the queue
  app.get("/healthz", (c) => c.text("ok"));

  app.get("/readyz", async (c) => {
    try {
      await pTimeout(store.ping(), {
        milliseconds: 1_000,
        message: "ping timeout",
      });
      return c.text("ok");
    } catch {
      return c.text("redis down", 503);
    }
  });

  app.post(
    "/send",
    bearerAuth({ token }),
    tbValidator("json", sendBodySchema),
    async (c) => {
      const body = c.req.valid("json");
      // Continue the caller's trace; absent a traceparent this starts a
      // fresh trace, so senders need no instrumentation.
      const inbound = propagation.extract(
        context.active(),
        Object.fromEntries(c.req.raw.headers.entries()),
      );
      return context.with(inbound, () =>
        tracer.startActiveSpan(
          "send.enqueue",
          { kind: SpanKind.SERVER },
          async (span) => {
            try {
              if (
                await pTimeout(isSuppressed(store, body.to), {
                  milliseconds: 1_000,
                  message: "suppression check timeout",
                })
              )
                return c.text("suppressed", 422);
              // the queue is the process boundary: stamp the carrier into
              // the job so the worker continues the same trace
              const carrier: Record<string, string> = {};
              propagation.inject(context.active(), carrier);
              await pTimeout(queue.add("send", { ...body, _trace: carrier }), {
                milliseconds: 2_000,
                message: "enqueue timeout",
              });
            } catch (err) {
              span.recordException(err as Error);
              span.setStatus({ code: SpanStatusCode.ERROR });
              log.error({ err }, "enqueue failed");
              return c.text("queue unavailable", 503);
            } finally {
              span.end();
            }
            return c.json({ queued: true }); // 200 = accepted, never sent inline
          },
        ),
      );
    },
  );

  // stub: parse bounce/complaint -> suppress(), per-ESP verification
  // when layer 11 lands for real
  app.post("/webhooks/:esp", (c) => c.json({ ok: true }));

  return app;
}
