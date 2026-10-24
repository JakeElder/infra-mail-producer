import { Hono } from "hono";
import pTimeout from "p-timeout";
import { bearerAuth } from "hono/bearer-auth";
import { tbValidator } from "@hono/typebox-validator";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import { isSuppressed } from "./lib/suppression";
import { sendBodySchema, type SendBody } from "./lib/schema";

// Structural minimums: fakes in tests satisfy these without casts
export type ServerDeps = {
  queue: { add: (name: string, data: SendBody) => Promise<unknown> };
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
      try {
        if (
          await pTimeout(isSuppressed(store, body.to), {
            milliseconds: 1_000,
            message: "suppression check timeout",
          })
        )
          return c.text("suppressed", 422);
        await pTimeout(queue.add("send", body), {
          milliseconds: 2_000,
          message: "enqueue timeout",
        });
      } catch (err) {
        log.error({ err }, "enqueue failed");
        return c.text("queue unavailable", 503);
      }
      return c.json({ queued: true }); // 200 = accepted, never sent inline
    },
  );

  // stub: parse bounce/complaint -> suppress(), per-ESP verification
  // when layer 11 lands for real
  app.post("/webhooks/:esp", (c) => c.json({ ok: true }));

  return app;
}
