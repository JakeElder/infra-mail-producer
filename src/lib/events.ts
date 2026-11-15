import type { LaneName } from "./schema";
import type { CorrelationDimensions } from "./correlation";

type EventDefinition = {
  level: "debug" | "info" | "warn" | "error";
  message: string;
  payload: object;
};

export type FailurePayload = Partial<CorrelationDimensions> & {
  err: string;
  code?: string;
  cause?: string;
  operation?: "queue.add" | "suppression.check";
  jobId?: string;
  lane?: LaneName;
  attempt?: number;
  maxAttempts?: number;
  willRetry?: boolean;
  responseCode?: number;
  stage?: string;
};

/** Named telemetry contracts; payloads never contain recipient or content data. */
export const EVENTS = {
  "runtime.config.initialized": {
    level: "info",
    message: "runtime config initialized",
    payload: {} as { values: Record<string, unknown> },
  },
  "runtime.config.changed": {
    level: "info",
    message: "runtime config changed",
    payload: {} as { diff: string },
  },
  "mail.enqueue.accepted": {
    level: "info",
    message: "mail enqueue accepted",
    payload: {} as CorrelationDimensions & { jobId: string; lane: LaneName },
  },
  "mail.enqueue.failed": {
    level: "error",
    message: "mail enqueue failed",
    payload: {} as FailurePayload,
  },
  "mail.send.suppressed": {
    level: "info",
    message: "mail send suppressed",
    payload: {} as CorrelationDimensions & {
      stage: "enqueue" | "process";
      lane: LaneName;
      jobId?: string;
      attempt?: number;
    },
  },
  "mail.send.sent": {
    level: "info",
    message: "mail sent",
    payload: {} as CorrelationDimensions & {
      jobId: string;
      lane: LaneName;
      messageId: string;
      attempt: number;
      queueDelayMs?: number;
    },
  },
  "mail.job.failed": {
    level: "error",
    message: "mail job failed",
    payload: {} as FailurePayload,
  },
  "mail.worker.failed": {
    level: "error",
    message: "mail worker failed",
    payload: {} as FailurePayload,
  },
  "valkey.connection.failed": {
    level: "error",
    message: "valkey connection failed",
    payload: {} as FailurePayload,
  },
  "server.request.failed": {
    level: "error",
    message: "request failed",
    payload: {} as FailurePayload,
  },
  "process.exception.fatal": {
    level: "error",
    message: "uncaught process exception",
    payload: {} as FailurePayload,
  },
  "process.promise.rejected": {
    level: "error",
    message: "unhandled promise rejection",
    payload: {} as FailurePayload,
  },
  "process.shutdown.failed": {
    level: "error",
    message: "process shutdown failed",
    payload: {} as FailurePayload,
  },
} satisfies Record<string, EventDefinition>;

export type EventName = keyof typeof EVENTS;
export type EventPayload<K extends EventName> = (typeof EVENTS)[K]["payload"];
