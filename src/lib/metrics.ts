import { metrics } from "@opentelemetry/api";
import type { Queue } from "bullmq";
import type { MailLabels } from "./correlation";

const meter = metrics.getMeter("infra-mail-producer");
const labels = (value: MailLabels) => ({
  "mail.lane": value.lane,
  "mail.app": value.app,
  "mail.message.kind": value.messageKind,
});

const enqueueAccepted = meter.createCounter("mail.enqueue.accepted", {
  unit: "1",
  description: "Messages accepted into the mail queue",
});
const sendAttempts = meter.createCounter("mail.send.attempts", {
  unit: "1",
  description: "Provider send attempts by result",
});
const suppressed = meter.createCounter("mail.send.suppressed", {
  unit: "1",
  description: "Messages suppressed before provider delivery",
});
const sendDuration = meter.createHistogram("mail.send.duration.ms", {
  unit: "ms",
  description: "Provider HTTP send duration",
});
const queueDelay = meter.createHistogram("mail.queue.delay.ms", {
  unit: "ms",
  description: "Enqueue-to-process delay",
});
const queueDepth = meter.createObservableGauge("mail.queue.depth", {
  unit: "1",
  description: "Jobs currently held by the mail queue",
});

export const recordEnqueueAccepted = (value: MailLabels): void => {
  enqueueAccepted.add(1, labels(value));
};

export type SendAttemptResult = "sent" | "retry" | "failed";
export const recordSendAttempt = (
  value: MailLabels,
  result: SendAttemptResult,
): void => {
  sendAttempts.add(1, { ...labels(value), "mail.result": result });
};

export const recordSuppressed = (
  value: MailLabels,
  stage: "enqueue" | "process",
): void => {
  suppressed.add(1, { ...labels(value), "mail.stage": stage });
};

export const recordSendDuration = (
  value: MailLabels,
  durationMs: number,
  result: "sent" | "error",
): void => {
  sendDuration.record(durationMs, {
    ...labels(value),
    "mail.result": result,
  });
};

export const recordQueueDelay = (
  value: MailLabels,
  durationMs: number,
): void => {
  queueDelay.record(durationMs, labels(value));
};

export const registerQueueMetrics = (
  queue: Pick<Queue, "getJobCounts">,
): void => {
  queueDepth.addCallback(async (result) => {
    try {
      const counts = await queue.getJobCounts(
        "wait",
        "active",
        "delayed",
        "failed",
      );
      for (const state of ["wait", "active", "delayed", "failed"] as const) {
        result.observe(counts[state] ?? 0, { "mail.queue.state": state });
      }
    } catch {
      return;
    }
  });
};
