import { expect, test } from "bun:test";
import { metrics } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { mailLabels } from "../src/lib/correlation";

test("mail metrics expose bounded labels and queue states", async () => {
  const exporter = new InMemoryMetricExporter(
    AggregationTemporality.CUMULATIVE,
  );
  const reader = new PeriodicExportingMetricReader({
    exporter,
    exportIntervalMillis: 60_000,
  });
  const provider = new MeterProvider({ readers: [reader] });
  metrics.setGlobalMeterProvider(provider);
  const {
    recordEnqueueAccepted,
    recordQueueDelay,
    recordSendAttempt,
    recordSendDuration,
    recordSuppressed,
    registerQueueMetrics,
  } = await import("../src/lib/metrics");
  const labels = mailLabels(
    "maileroo",
    "2pm-web:verification:019b8f10-6a7b-7c8d-9e0f-123456789abc",
  );

  try {
    recordEnqueueAccepted(labels);
    recordSendAttempt(labels, "retry");
    recordSuppressed(labels, "process");
    recordSendDuration(labels, 125, "error");
    recordQueueDelay(labels, 250);
    registerQueueMetrics({
      getJobCounts: async () => ({
        wait: 3,
        active: 2,
        delayed: 1,
        failed: 4,
      }),
    });
    await provider.forceFlush();

    const collected = exporter.getMetrics().at(-1);
    const exported = (collected?.scopeMetrics ?? []).flatMap(
      (scope) => scope.metrics,
    );
    expect(exported.map((metric) => metric.descriptor.name).sort()).toEqual([
      "mail.enqueue.accepted",
      "mail.queue.delay.ms",
      "mail.queue.depth",
      "mail.send.attempts",
      "mail.send.duration.ms",
      "mail.send.suppressed",
    ]);

    const points: { attributes: Record<string, unknown>; value: unknown }[] =
      [];
    for (const metric of exported) {
      for (const point of metric.dataPoints) {
        points.push({ attributes: point.attributes, value: point.value });
      }
    }
    const queue: Record<string, unknown> = {};
    for (const point of points) {
      const state = point.attributes["mail.queue.state"];
      if (typeof state === "string") queue[state] = point.value;
    }
    expect(queue).toEqual({ wait: 3, active: 2, delayed: 1, failed: 4 });

    const appPoint = points.find(
      (point) => point.attributes["mail.app"] === "2pm-web",
    );
    expect(appPoint?.attributes).toMatchObject({
      "mail.lane": "maileroo",
      "mail.app": "2pm-web",
      "mail.message.kind": "verification",
    });
    expect(JSON.stringify(points)).not.toContain(
      "019b8f10-6a7b-7c8d-9e0f-123456789abc",
    );
  } finally {
    await provider.shutdown();
  }
});
