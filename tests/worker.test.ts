import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { JobData } from "../src/lib/schema";
import type { WorkerDeps } from "../src/worker";
import type { EventName } from "../src/lib/events";
import { ErrorCode } from "../src/lib/errors";
import { memory, provider } from "./tracing";
import { traceSampleBucket } from "../src/lib/trace-sampling";

type TestJob = {
  id: string;
  data: JobData;
  attemptsMade: number;
  opts: { attempts: number };
  timestamp: number;
  processedOn?: number;
};

let processJob: (job: TestJob) => Promise<void>;
let workerError: ((err: Error) => void) | undefined;
let workerOptions: { concurrency: number } | undefined;
let mails: Record<string, unknown>[];
let throws: Error | null;
const events: { name: EventName; payload: unknown }[] = [];

mock.module("bullmq", () => ({
  Worker: class {
    constructor(
      _queue: string,
      fn: (job: TestJob) => Promise<void>,
      options: { concurrency: number },
    ) {
      processJob = fn;
      workerOptions = options;
    }
    on(event: string, fn: (err: Error) => void): void {
      if (event === "error") workerError = fn;
    }
  },
}));
const settings = {
  LOG_LEVEL: "info",
  WORKER_CONCURRENCY: 5,
  TELEMETRY_TRACE_DOMAIN_PREFIX: "2pm-trace",
};
mock.module("../src/lib/config", () => ({ config: settings }));
mock.module("../src/lib/lanes", () => ({
  sendLaneMail: (lane: string, msg: Record<string, unknown>) => {
    mails.push({ lane, ...msg });
    if (throws) return Promise.reject(throws);
    return Promise.resolve({ messageId: "<t@2pm.io>" });
  },
}));

const { makeWorker, enqueueToProcessDelayMs } = await import("../src/worker");

const store = {
  sismember: (_key: string, member: string) =>
    Promise.resolve(member === "bounced@x.io" ? 1 : 0),
};
const log = {
  event: (name: EventName, payload: object) => {
    events.push({ name, payload });
  },
} as WorkerDeps["log"];

makeWorker({ connection: null as never, store, log });

const job = (
  over: Partial<JobData> &
    Partial<Pick<TestJob, "timestamp" | "processedOn" | "attemptsMade">> = {},
): TestJob => {
  const {
    timestamp = 1_000,
    processedOn = 2_500,
    attemptsMade = 0,
    ...data
  } = over;
  return {
    id: "job-1",
    attemptsMade,
    opts: { attempts: 3 },
    timestamp,
    processedOn,
    data: {
      lane: "mailpace",
      to: "a@b.io",
      subject: "s",
      html: "<html></html>",
      ...data,
    },
  };
};

beforeEach(() => {
  mails = [];
  throws = null;
  events.length = 0;
  memory.reset();
});

describe("worker", () => {
  test("passes the job ID and correlation tag and emits a recipient-free success", async () => {
    await processJob(job({ tag: "2pm-web:verification:abc" }));
    expect(mails[0]).toMatchObject({
      jobId: "job-1",
      tag: "2pm-web:verification:abc",
    });
    expect(events.at(-1)).toMatchObject({
      name: "mail.send.sent",
      payload: {
        jobId: "job-1",
        lane: "mailpace",
        attempt: 1,
        app: "2pm-web",
        messageKind: "verification",
      },
    });
    expect(JSON.stringify(events)).not.toContain("a@b.io");
  });

  test("omits the tag when absent and falls back to the new root trace ID", async () => {
    await processJob(job());
    expect(mails[0].tag).toBeUndefined();
    await provider.forceFlush();
    const span = memory
      .getFinishedSpans()
      .find((candidate) => candidate.name === "send.process");
    expect(span?.attributes).toMatchObject({
      "telemetry.class": "mail",
      "telemetry.sample.bucket": traceSampleBucket(
        span?.spanContext().traceId ?? "",
      ),
    });
  });

  test("uses the enqueue correlation bucket for processing and retries", async () => {
    const tag = "2pm-web:verification:6f1c77a4-32a2-4f0b-bf51-4b8a2e5f9d00";
    await processJob(job({ tag }));
    await processJob(job({ tag, attemptsMade: 1 }));
    await provider.forceFlush();
    const spans = memory
      .getFinishedSpans()
      .filter((candidate) => candidate.name === "send.process");
    expect(spans).toHaveLength(2);
    for (const span of spans) {
      expect(span.attributes).toMatchObject({
        "telemetry.class": "mail",
        "telemetry.sample.bucket": 2770,
      });
      expect(JSON.stringify(span.attributes)).not.toContain("6f1c77a4");
    }
  });

  test("keeps usable propagated context without re-stamping the child", async () => {
    const traceId = "4bf92f3577b34da6a225529e5d0ee3b0";
    await processJob(
      job({
        tag: "correlation-tag",
        _trace: {
          traceparent: `00-${traceId}-00f067aa0ba902b7-01`,
        },
      }),
    );
    await provider.forceFlush();
    const span = memory
      .getFinishedSpans()
      .find((candidate) => candidate.name === "send.process");
    expect(span?.spanContext().traceId).toBe(traceId);
    expect(span?.attributes["telemetry.class"]).toBeUndefined();
    expect(span?.attributes["telemetry.sample.bucket"]).toBeUndefined();
  });

  test("ignores an invalid carrier and stamps a new mail root", async () => {
    await processJob(
      job({
        tag: "2pm-web:verification:6f1c77a4-32a2-4f0b-bf51-4b8a2e5f9d00",
        _trace: { traceparent: "invalid" },
      }),
    );
    await provider.forceFlush();
    const span = memory
      .getFinishedSpans()
      .find((candidate) => candidate.name === "send.process");
    expect(span?.attributes).toMatchObject({
      "telemetry.class": "mail",
      "telemetry.sample.bucket": 2770,
    });
  });

  test("worker concurrency comes from validated config, defaulting to 5", () => {
    expect(workerOptions?.concurrency).toBe(5);
    settings.WORKER_CONCURRENCY = 12;
    makeWorker({ connection: null as never, store, log });
    expect(workerOptions?.concurrency).toBe(12);
    settings.WORKER_CONCURRENCY = 5;
  });

  test("computes enqueue-to-process delay from BullMQ job timestamps", () => {
    expect(
      enqueueToProcessDelayMs({ timestamp: 1_000, processedOn: 2_500 }),
    ).toBe(1_500);
    expect(enqueueToProcessDelayMs({ timestamp: 3_000 }, () => 3_750)).toBe(
      750,
    );
    expect(
      enqueueToProcessDelayMs({ timestamp: 5_000, processedOn: 4_900 }),
    ).toBe(0);
  });

  test("attributes enqueue-to-process delay to the send.process span and sent event", async () => {
    await processJob(job({ timestamp: 1_000, processedOn: 2_500 }));
    await provider.forceFlush();
    const span = memory
      .getFinishedSpans()
      .find((s) => s.name === "send.process");
    expect(span?.attributes["mail.queue.delay_ms"]).toBe(1_500);
    expect(events.at(-1)).toMatchObject({
      name: "mail.send.sent",
      payload: { queueDelayMs: 1_500 },
    });
  });

  test("uses an HTTP send span with bounded routing dimensions", async () => {
    await processJob(job({ tag: "2pm-web:verification:abc" }));
    await provider.forceFlush();
    const span = memory.getFinishedSpans().find((s) => s.name === "http.send");
    expect(span?.attributes).toMatchObject({
      "mail.lane": "mailpace",
      "mail.app": "2pm-web",
      "mail.message.kind": "verification",
    });
  });

  test("a suppressed address between enqueue and process does not send", async () => {
    await processJob(job({ to: "bounced@x.io" }));
    expect(mails).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({
      name: "mail.send.suppressed",
      payload: { stage: "process", jobId: "job-1" },
    });
    expect(JSON.stringify(events)).not.toContain("bounced@x.io");
  });

  test("HTTP failures sanitize events, mark both spans, and rethrow", async () => {
    throws = Object.assign(new Error("recipient a@b.io rejected"), {
      code: "EENVELOPE",
      responseCode: 550,
    });
    await expect(processJob(job({ lane: "king" }))).rejects.toThrow(
      ErrorCode.HTTP_SEND_FAILED,
    );
    expect(events.at(-1)).toMatchObject({
      name: "mail.job.failed",
      payload: {
        code: ErrorCode.HTTP_SEND_FAILED,
        attempt: 1,
        maxAttempts: 3,
        willRetry: true,
      },
    });
    expect(JSON.stringify(events)).not.toContain("a@b.io");
    expect(JSON.stringify(events)).not.toContain("rejected");
    await provider.forceFlush();
    const spans = memory.getFinishedSpans();
    expect(spans.find((s) => s.name === "http.send")?.status.code).toBe(2);
    expect(spans.find((s) => s.name === "send.process")?.status.code).toBe(2);
    const telemetry = spans.map((span) => ({
      name: span.name,
      events: span.events.map((event) => ({
        name: event.name,
        attributes: event.attributes,
      })),
    }));
    expect(JSON.stringify(telemetry)).not.toContain("recipient a@b.io");
  });

  test("background worker errors have their own event", () => {
    workerError?.(new Error("queue store down"));
    expect(events.at(-1)).toMatchObject({
      name: "mail.worker.failed",
      payload: { cause: "Error" },
    });
  });
});
