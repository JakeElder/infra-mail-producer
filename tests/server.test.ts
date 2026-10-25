import { describe, expect, test } from "bun:test";
import { makeApp, type ServerDeps } from "../src/server";
import type { SendBody } from "../src/lib/schema";

const sent: SendBody[] = [];

const deps: ServerDeps = {
  queue: {
    add: async (_name: string, data: SendBody) => {
      sent.push(data);
      return { id: "1" };
    },
  },
  store: {
    ping: async () => "PONG",
    sismember: async (_key: string, member: string) =>
      member === "bounced@x.io" ? 1 : 0,
  },
  token: "test-token",
  log: { error: () => {} },
};

const app = makeApp(deps);
const send = (body: unknown, token = "test-token") =>
  app.request("/send", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

const valid = {
  lane: "mailpace",
  to: "a@b.io",
  subject: "s",
  html: "<html><body>code</body></html>",
};

describe("app", () => {
  test("healthz is trivial", async () => {
    expect((await app.request("/healthz")).status).toBe(200);
  });

  test("send without auth is 401", async () => {
    expect((await send(valid, "wrong")).status).toBe(401);
  });

  test("send with an unknown lane is 400", async () => {
    expect((await send({ ...valid, lane: "nope" })).status).toBe(400);
  });

  test("send to a suppressed address is 422", async () => {
    expect((await send({ ...valid, to: "bounced@x.io" })).status).toBe(422);
  });

  test("send without html is 400", async () => {
    const { html: _html, ...noHtml } = valid;
    expect((await send(noHtml)).status).toBe(400);
  });

  test("send with the old template+props body is 400", async () => {
    const legacy = {
      ...valid,
      template: "verification-code",
      props: { code: "123456" },
    };
    expect((await send(legacy)).status).toBe(400);
  });

  test("send happy path enqueues", async () => {
    sent.length = 0;
    const res = await send(valid);
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("a@b.io");
    expect(sent[0].tag).toBeUndefined();
  });

  test("send accepts an optional correlation tag", async () => {
    sent.length = 0;
    const res = await send({ ...valid, tag: "2pm-web:verification:abc" });
    expect(res.status).toBe(200);
    expect(sent[0].tag).toBe("2pm-web:verification:abc");
  });
});
