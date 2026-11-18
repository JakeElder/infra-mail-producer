import { describe, expect, beforeEach, mock, test } from "bun:test";
import { context, propagation, trace } from "@opentelemetry/api";
import { memory, provider } from "./tracing";
import { ErrorCode } from "../src/lib/errors";
import type { EventName } from "../src/lib/events";
import type { JobData, LaneName } from "../src/lib/schema";
import type { ServerDeps } from "../src/server";
import { traceSampleBucket } from "../src/lib/trace-sampling";

mock.module("../src/lib/config", () => ({
  config: {
    LOG_LEVEL: "info",
    TELEMETRY_TRACE_DOMAIN_PREFIX: "2pm-trace",
  },
}));

const { makeApp } = await import("../src/server");

const sent: JobData[] = [];
const events: { name: EventName; payload: unknown }[] = [];
let enqueueError: Error | null;
let currentLane: LaneName = "mailpace";

const deps: ServerDeps = {
  queue: {
    add: async (_name: string, data: JobData) => {
      if (enqueueError) throw enqueueError;
      sent.push(data);
      return { id: "1" };
    },
  },
  store: {
    ping: async () => "PONG",
    sismember: async (_key: string, member: string) =>
      member === "bounced@x.io" ? 1 : 0,
  },
  token: "test-token",
  getLane: () => currentLane,
  log: {
    event: (name: EventName, payload: object) => {
      events.push({ name, payload });
    },
  } as ServerDeps["log"],
};

const app = makeApp(deps);

beforeEach(() => {
  events.length = 0;
  memory.reset();
  enqueueError = null;
  currentLane = "mailpace";
});
const send = (body: unknown, token = "test-token", extraHeaders = {}) =>
  app.request("/send", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });

const valid = {
  to: "a@b.io",
  subject: "s",
  html: "<html><body>code</body></html>",
};

describe("app", () => {
  test("healthz is trivial", async () => {
    expect((await app.request("/healthz")).status).toBe(200);
  });

  test("send without auth is 401", async () => {
    expect((await send(valid, "wrong")).status).toBe(401);
  });

  test("send with a client-supplied lane is 400", async () => {
    expect((await send({ ...valid, lane: "maileroo" })).status).toBe(400);
  });

  test("send to a suppressed address is 422", async () => {
    expect((await send({ ...valid, to: "bounced@x.io" })).status).toBe(422);
  });

  test("queue failures are sanitized and emit the registered event", async () => {
    enqueueError = new Error("valkey secret details");
    const res = await send(valid);
    expect(res.status).toBe(503);
    expect(await res.text()).toBe("queue unavailable");
    expect(events.at(-1)).toMatchObject({
      name: "mail.enqueue.failed",
      payload: {
        code: ErrorCode.QUEUE_ADD_FAILED,
        operation: "queue.add",
        cause: "Error",
      },
    });
    expect(JSON.stringify(events)).not.toContain("valkey secret details");
    expect(JSON.stringify(events)).not.toContain("a@b.io");
  });

  test("send without html is 400", async () => {
    const { html: _html, ...noHtml } = valid;
    expect((await send(noHtml)).status).toBe(400);
  });

  test("send with the old template+props body is 400", async () => {
    const legacy = {
      ...valid,
      template: "verification-code",
      props: { code: "123456" },
    };
    expect((await send(legacy)).status).toBe(400);
  });

  test("send happy path enqueues", async () => {
    sent.length = 0;
    const res = await send(valid);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ queued: true, jobId: "1" });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("a@b.io");
    expect(sent[0].lane).toBe("mailpace");
    expect(sent[0].tag).toBeUndefined();
  });

  test("send uses the current runtime lane", async () => {
    sent.length = 0;
    currentLane = "maileroo";
    const res = await send(valid);
    expect(res.status).toBe(200);
    expect(sent[0].lane).toBe("maileroo");
    expect(events.at(-1)).toMatchObject({
      name: "mail.enqueue.accepted",
      payload: { lane: "maileroo" },
    });
  });

  test("send accepts an optional correlation tag", async () => {
    sent.length = 0;
    const res = await send({ ...valid, tag: "2pm-web:verification:abc" });
    expect(res.status).toBe(200);
    expect(sent[0].tag).toBe("2pm-web:verification:abc");
    expect(events.at(-1)).toMatchObject({
      name: "mail.enqueue.accepted",
      payload: { app: "2pm-web", messageKind: "verification" },
    });
  });

  test("stamps mail sampling attributes from the correlation ID", async () => {
    const res = await send({
      ...valid,
      tag: "2pm-web:verification:6f1c77a4-32a2-4f0b-bf51-4b8a2e5f9d00",
    });
    expect(res.status).toBe(200);
    await provider.forceFlush();
    const span = memory
      .getFinishedSpans()
      .find((candidate) => candidate.name === "send.enqueue");
    expect(span?.attributes).toMatchObject({
      "telemetry.class": "mail",
      "telemetry.sample.bucket": 2770,
    });
    expect(JSON.stringify(span?.attributes)).not.toContain("6f1c77a4");
  });

  test("uses the current trace ID when the correlation tag is unusable", async () => {
    const res = await send({ ...valid, tag: "   " });
    expect(res.status).toBe(200);
    await provider.forceFlush();
    const span = memory
      .getFinishedSpans()
      .find((candidate) => candidate.name === "send.enqueue");
    expect(span?.attributes).toMatchObject({
      "telemetry.class": "mail",
      "telemetry.sample.bucket": traceSampleBucket(
        span?.spanContext().traceId ?? "",
      ),
    });
  });

  test("threads the caller's trace context into the job payload", async () => {
    await trace.getTracer("test").startActiveSpan("caller", async (parent) => {
      const headers: Record<string, string> = {};
      propagation.inject(context.active(), headers);
      sent.length = 0;
      const res = await send(valid, "test-token", headers);
      expect(res.status).toBe(200);
      // the enqueue span is a child of the caller: same trace id, and the
      // carrier rides in the job, not the client body schema
      const tp = sent[0]._trace?.traceparent ?? "";
      expect(tp.startsWith(`00-${parent.spanContext().traceId}-`)).toBe(true);
      await provider.forceFlush();
      const enqueue = memory
        .getFinishedSpans()
        .find((candidate) => candidate.name === "send.enqueue");
      expect(enqueue?.attributes["telemetry.class"]).toBeUndefined();
      expect(enqueue?.attributes["telemetry.sample.bucket"]).toBeUndefined();
    });
  });

  test("threads sanitized e2e baggage into the job carrier", async () => {
    sent.length = 0;
    const res = await send(valid, "test-token", {
      baggage:
        "e2e.suite=2pm-web-mail-flow,e2e.run_id=01234567-89ab-cdef-0123-456789abcdef,recipient=a@b.io",
    });
    expect(res.status).toBe(200);
    expect(sent[0]._trace?.baggage).toBe(
      "e2e.suite=2pm-web-mail-flow,e2e.run_id=01234567-89ab-cdef-0123-456789abcdef",
    );
  });

  test("drops baggage whose values fail validation", async () => {
    sent.length = 0;
    const res = await send(valid, "test-token", {
      baggage: "e2e.suite=UPPER,e2e.run_id=not-a-uuid",
    });
    expect(res.status).toBe(200);
    expect(sent[0]._trace?.baggage).toBeUndefined();
  });

  test("stamps the enqueue span's context with no inbound trace", async () => {
    sent.length = 0;
    await send(valid);
    // no traceparent header: the enqueue span starts a fresh trace, and
    // the carrier still rides the job so the worker continues it
    expect(sent[0]._trace?.traceparent ?? "").toMatch(
      /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/,
    );
  });
});
