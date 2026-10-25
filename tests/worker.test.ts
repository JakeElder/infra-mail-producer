import { describe, expect, mock, test } from "bun:test";
import type { JobData } from "../src/lib/schema";

let processJob: (job: { data: JobData }) => Promise<void>;
let mails: Record<string, unknown>[];
let throws: Error | null;

mock.module("bullmq", () => ({
  Worker: class {
    constructor(_queue: string, fn: (job: { data: JobData }) => Promise<void>) {
      processJob = fn;
    }
    on(): void {}
  },
}));
mock.module("../src/lib/lanes", () => ({
  lanes: {
    mailpace: {
      from: "2pm <auto@2pm.io>",
      replyTo: "jake@2pm.io",
      transport: {
        sendMail: (msg: Record<string, unknown>) => {
          mails.push(msg);
          if (throws) return Promise.reject(throws);
          return Promise.resolve({ messageId: "<t@2pm.io>" });
        },
      },
    },
    king: {
      from: "2pm <auto@2pm.io>",
      replyTo: "jake@2pm.io",
      transport: {
        sendMail: () => Promise.resolve({ messageId: "<t@2pm.io>" }),
      },
    },
  },
}));

const { makeWorker } = await import("../src/worker");

const store = {
  sismember: (_key: string, member: string) =>
    Promise.resolve(member === "bounced@x.io" ? 1 : 0),
};
const log = { info: () => {}, error: () => {} };

makeWorker({ connection: null as never, store, log });

const job = (over: Partial<JobData> = {}) => ({
  data: {
    lane: "mailpace" as const,
    to: "a@b.io",
    subject: "s",
    html: "<html></html>",
    ...over,
  },
});

describe("worker", () => {
  test("sends with the tag header when present", async () => {
    mails = [];
    throws = null;
    await processJob(job({ tag: "2pm-web:verification:abc" }));
    expect(mails).toHaveLength(1);
    expect(mails[0].headers).toEqual({
      "X-MailPace-Tags": "2pm-web:verification:abc",
    });
  });

  test("omits the header without a tag and tolerates a missing carrier", async () => {
    mails = [];
    throws = null;
    await processJob(job());
    expect(mails[0].headers).toBeUndefined();
  });

  test("a suppressed address between enqueue and process does not send", async () => {
    mails = [];
    throws = null;
    await processJob(job({ to: "bounced@x.io" }));
    expect(mails).toHaveLength(0);
  });

  test("send failures propagate for the retry policy", async () => {
    mails = [];
    throws = new Error("smtp down");
    await expect(processJob(job())).rejects.toThrow("smtp down");
  });
});
