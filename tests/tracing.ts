import { context, propagation, trace } from "@opentelemetry/api";
import { BaggageSpanProcessor } from "@opentelemetry/baggage-span-processor";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from "@opentelemetry/core";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";

import { isE2EBaggageKey } from "../src/lib/e2e-baggage";

// The single global provider for the whole test process. bun test loads every
// test file into one process and setGlobalTracerProvider is first-write-wins,
// so any file registering its own provider decides (silently, load-order
// dependent) whether spans reach an exporter. Nothing leaves the process.
export const memory = new InMemorySpanExporter();

export const provider = new TracerProvider({
  spanProcessors: [
    // Mirrors the preload SDK: baggage entries become span attributes only
    // when they pass the e2e key filter.
    new BaggageSpanProcessor(isE2EBaggageKey),
    new SimpleSpanProcessor({ exporter: memory }),
  ],
});
trace.setGlobalTracerProvider(provider);
context.setGlobalContextManager(new AsyncLocalStorageContextManager());
// TraceContext + Baggage matches the preload SDK's default propagators.
propagation.setGlobalPropagator(
  new CompositePropagator({
    propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()],
  }),
);
