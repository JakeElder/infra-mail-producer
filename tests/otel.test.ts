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
  wrapFetch();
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
});
