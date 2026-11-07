import { context, propagation } from "@opentelemetry/api";
import { beforeEach, describe, expect, test } from "bun:test";
import { tracer, wrapFetch } from "../src/lib/otel";
import { memory, provider } from "./tracing";

let calls: { url: string; headers: Headers }[];
let responder: () => Response;

beforeEach(() => {
  memory.reset();
  calls = [];
  responder = () => new Response(null, { status: 202 });
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    calls.push({
      url: String(input instanceof Request ? input.url : input),
      headers: new Headers(
        input instanceof Request ? input.headers : init?.headers,
      ),
    });
    return responder();
  }) as typeof fetch;
  wrapFetch({
    allowsBaggageEgress: (url) => url.hostname === "mailer.test",
  });
});

describe("wrapFetch", () => {
  test("spans the call and injects traceparent", async () => {
    await tracer.startActiveSpan("test.root", async (root) => {
      await fetch("http://mailer.test/send", { method: "POST" });
      const tp = calls[0].headers.get("traceparent") ?? "";
      expect(tp.startsWith(`00-${root.spanContext().traceId}-`)).toBe(true);
    });
    await provider.forceFlush();
    const span = memory.getFinishedSpans().find((s) => s.name === "http.post");
    expect(span).toBeDefined();
    expect(span!.parentSpanContext?.spanId).toBeDefined();
    expect(span!.attributes).toMatchObject({
      "http.request.method": "POST",
      "server.address": "mailer.test",
      "url.path": "/send",
      "http.response.status_code": 202,
    });
  });

  test("marks 5xx responses as errors", async () => {
    responder = () => new Response(null, { status: 502 });
    await fetch("http://mailer.test/send", { method: "POST" });
    await provider.forceFlush();
    const span = memory.getFinishedSpans().find((s) => s.name === "http.post");
    expect(span!.status.code).toBe(2); // SpanStatusCode.ERROR
  });

  test("records exceptions and rethrows", async () => {
    globalThis.fetch = (() => Promise.reject(new Error("down"))) as never;
    wrapFetch();
    await expect(fetch("http://mailer.test/")).rejects.toThrow("down");
    await provider.forceFlush();
    const span = memory.getFinishedSpans().find((s) => s.name === "http.get");
    expect(span!.status.code).toBe(2);
  });

  test("injects baggage only for owned egress destinations", async () => {
    const runId = "01234567-89ab-cdef-0123-456789abcdef";
    const carrier = propagation.setBaggage(
      context.active(),
      propagation.createBaggage({
        "e2e.suite": { value: "2pm-web-mail-flow" },
        "e2e.run_id": { value: runId },
      }),
    );
    await context.with(carrier, async () => {
      await tracer.startActiveSpan("test.root", async () => {
        await fetch("http://mailer.test/send", { method: "POST" });
        await fetch("https://app.mailpace.com/api/v1/send", {
          method: "POST",
        });
      });
    });
    expect(calls[0].headers.get("baggage")).toContain(
      `e2e.suite=2pm-web-mail-flow`,
    );
    const thirdParty = calls[1];
    expect(thirdParty.headers.get("baggage")).toBeNull();
    expect(thirdParty.headers.get("traceparent")).toMatch(/^00-/);
  });
});
