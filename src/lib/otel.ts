import {
  context,
  propagation,
  trace,
  SpanKind,
  SpanStatusCode,
  type Tracer,
} from "@opentelemetry/api";
import { AppError } from "./errors";

// No-op ProxyTracer until the preloaded SDK (src/instrument.ts) registers,
// so callers never branch on OTEL_ENABLED.
/** One tracer for the app; span names carry the structure. */
export const tracer: Tracer = trace.getTracer("infra-mail-producer");

/**
 * Wraps globalThis.fetch: every outbound call gets a CLIENT span plus an
 * injected traceparent. bun's fetch is a native builtin - no module
 * instrumentation can see it, so a global wrap is the only mechanism.
 * Called once by the preload when tracing is enabled.
 */
export const wrapFetch = (): void => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    return tracer.startActiveSpan(
      `http.${method.toLowerCase()}`,
      {
        kind: SpanKind.CLIENT,
        attributes: {
          "http.request.method": method,
          "server.address": url.host,
          "url.path": url.pathname,
        },
      },
      async (span) => {
        const headers = new Headers(
          input instanceof Request ? input.headers : init?.headers,
        );
        // Headers is a class: the default TextMapSetter would set a
        // property, not a header entry
        propagation.inject(context.active(), headers, {
          set: (h, k, v) => h.set(k, v),
        });
        try {
          const res =
            input instanceof Request
              ? await original(new Request(input, { headers }))
              : await original(input, { ...init, headers });
          span.setAttribute("http.response.status_code", res.status);
          if (res.status >= 500) {
            span.setStatus({ code: SpanStatusCode.ERROR });
          }
          return res;
        } catch (err) {
          span.recordException(
            err instanceof AppError ? err : new Error("UNEXPECTED_FAILURE"),
          );
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw err;
        } finally {
          span.end();
        }
      },
    );
  }) as typeof fetch;
};

export { context, propagation } from "@opentelemetry/api";
