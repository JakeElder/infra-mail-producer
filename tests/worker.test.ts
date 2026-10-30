import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { JobData } from "../src/lib/schema";
import type { WorkerDeps } from "../src/worker";
import type { EventName } from "../src/lib/events";
import { ErrorCode } from "../src/lib/errors";
import { memory, provider } from "./tracing";

type TestJob = {
  id: string;
  data: JobData;
  attemptsMade: number;
  opts: { attempts: number };
};

let processJob: (job: TestJob) => Promise<void>;
let workerError: ((err: Error) => void) | undefined;
let mails: Record<string, unknown>[];
let throws: Error | null;
const events: { name: EventName; payload: unknown }[] = [];

mock.module("bullmq", () => ({
  Worker: class {
    constructor(_queue: string, fn: (job: TestJob) => Promise<void>) {
      processJob = fn;
    }
    on(event: string, fn: (err: Error) => void): void {
      if (event === "error") workerError = fn;
    }
  },
}));
mock.module("../src/lib/config", () => ({
  config: { LOG_LEVEL: "info" },
}));
mock.module("../src/lib/lanes", () => ({
  lanes: {
    mailpace: {
      from: "2pm <auto@2pm.io>",
      replyTo: "jake@2pm.io",
    },
    king: {
      from: "2pm <auto@2pm.io>",
      replyTo: "jake@2pm.io",
    },
    maileroo: {
      from: "2pm <auto@2pm.io>",
      replyTo: "jake@2pm.io",
    },
  },
  sendLaneMail: (lane: string, msg: Record<string, unknown>) => {
    mails.push({ lane, ...msg });
    if (throws) return Promise.reject(throws);
    return Promise.resolve({ messageId: "<t@2pm.io>" });
  },
  closeLanes: () => {},
}));

const { makeWorker } = await import("../src/worker");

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

const job = (over: Partial<JobData> = {}): TestJob => ({
  id: "job-1",
  attemptsMade: 0,
  opts: { attempts: 3 },
  data: {
    lane: "mailpace",
    to: "a@b.io",
    subject: "s",
    html: "<html></html>",
    ...over,
  },
});

beforeEach(() => {
  mails = [];
  throws = null;
  events.length = 0;
  memory.reset();
});

describe("worker", () => {
  test("sends the MailPace tag header and emits a recipient-free success", async () => {
    await processJob(job({ tag: "2pm-web:verification:abc" }));
    expect(mails[0].headers).toEqual({
      "X-MailPace-Tags": "2pm-web:verification:abc",
    });
    expect(events.at(-1)).toMatchObject({
      name: "mail.send.sent",
      payload: { jobId: "job-1", lane: "mailpace", attempt: 1 },
    });
    expect(JSON.stringify(events)).not.toContain("a@b.io");
  });

  test("sends the Maileroo correlation tag header", async () => {
    await processJob(
      job({ lane: "maileroo", tag: "2pm-web:verification:abc" }),
    );
    expect(mails[0].headers).toEqual({
      "X-Tag-correlation": "2pm-web:verification:abc",
    });
  });

  test("omits the header without a tag and tolerates a missing carrier", async () => {
    await processJob(job());
    expect(mails[0].headers).toBeUndefined();
  });

  test("omits correlation headers for King", async () => {
    await processJob(job({ lane: "king", tag: "2pm-web:verification:abc" }));
    expect(mails[0].headers).toBeUndefined();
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

  test("SMTP failures sanitize events, mark both spans, and rethrow", async () => {
    throws = Object.assign(new Error("recipient a@b.io rejected"), {
      code: "EENVELOPE",
      responseCode: 550,
    });
    await expect(processJob(job())).rejects.toThrow(ErrorCode.SMTP_SEND_FAILED);
    expect(events.at(-1)).toMatchObject({
      name: "mail.job.failed",
      payload: {
        code: ErrorCode.SMTP_SEND_FAILED,
        smtpCode: "EENVELOPE",
        responseCode: 550,
        attempt: 1,
        maxAttempts: 3,
        willRetry: true,
      },
    });
    expect(JSON.stringify(events)).not.toContain("a@b.io");
    expect(JSON.stringify(events)).not.toContain("rejected");
    await provider.forceFlush();
    const spans = memory.getFinishedSpans();
    expect(spans.find((s) => s.name === "smtp.send")?.status.code).toBe(2);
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
