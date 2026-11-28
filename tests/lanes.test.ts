import { beforeEach, describe, expect, mock, test } from "bun:test";

const defaultMailPaceApiUrl = "https://app.mailpace.com/api/v1/send";
const defaultEspDoubleApiUrl = "http://10.10.0.180:8080/api/v1/send";
const settings = {
  ESP_DOUBLE_API_URL: defaultEspDoubleApiUrl,
  ESP_DOUBLE_API_TOKEN: "esp-double-token",
  MAILPACE_API_URL: defaultMailPaceApiUrl,
  MAILPACE_API_TOKEN: "mailpace-token",
  KING_SMTP_API_KEY: "king-key",
  MAILEROO_API_KEY: "maileroo-key",
  RESEND_API_KEY: "resend-key",
};
mock.module("../src/lib/config", () => ({ config: settings }));

const { sendLaneMail } = await import("../src/lib/lanes");
const { ErrorCode } = await import("../src/lib/errors");
const originalFetch = global.fetch;

const message = {
  jobId: "job-42",
  to: "recipient@example.com",
  subject: "Verification",
  html: "<html></html>",
  tag: "2pm-web:verification:abc",
};

describe("HTTP lanes", () => {
  beforeEach(() => {
    settings.ESP_DOUBLE_API_URL = defaultEspDoubleApiUrl;
    settings.ESP_DOUBLE_API_TOKEN = "esp-double-token";
    settings.MAILPACE_API_URL = defaultMailPaceApiUrl;
    global.fetch = originalFetch;
  });

  test("MailPace sends native tags and an idempotent request", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    global.fetch = mock((url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return Promise.resolve(
        Response.json({ id: 456, status: "queued" }, { status: 200 }),
      );
    }) as unknown as typeof fetch;

    await expect(sendLaneMail("mailpace", message)).resolves.toEqual({
      messageId: "456",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://app.mailpace.com/api/v1/send");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.headers).toMatchObject({
      "MailPace-Server-Token": "mailpace-token",
      "Idempotency-Key": "job-42",
    });
    expect(JSON.parse(calls[0].init?.body as string)).toEqual({
      from: "2pm <auto@2pm.io>",
      replyto: "jake+auto@2pm.io",
      to: "recipient@example.com",
      subject: "Verification",
      htmlbody: "<html></html>",
      tags: ["2pm-web:verification:abc"],
    });
  });

  test("MailPace sends to the configured API URL", async () => {
    settings.MAILPACE_API_URL = "http://10.10.0.180:8080/api/v1/send";
    const calls: string[] = [];
    global.fetch = mock((url: unknown) => {
      calls.push(String(url));
      return Promise.resolve(Response.json({ id: 456 }, { status: 200 }));
    }) as unknown as typeof fetch;

    await expect(sendLaneMail("mailpace", message)).resolves.toEqual({
      messageId: "456",
    });
    expect(calls).toEqual(["http://10.10.0.180:8080/api/v1/send"]);
  });

  test("ESP double uses its independent endpoint and token", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    global.fetch = mock((url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return Promise.resolve(Response.json({ id: 789 }));
    }) as unknown as typeof fetch;

    await expect(sendLaneMail("esp-double", message)).resolves.toEqual({
      messageId: "789",
    });
    expect(calls[0].url).toBe(defaultEspDoubleApiUrl);
    expect(calls[0].init?.headers).toMatchObject({
      "X-ESP-Double-Token": "esp-double-token",
      "Idempotency-Key": "job-42",
    });
    expect(JSON.parse(calls[0].init?.body as string)).toMatchObject({
      to: "recipient@example.com",
      tags: ["2pm-web:verification:abc"],
    });
  });

  test("ESP double does not fall back to MailPace configuration", async () => {
    settings.ESP_DOUBLE_API_URL = "";
    await expect(sendLaneMail("esp-double", message)).rejects.toThrow(
      ErrorCode.HTTP_SEND_FAILED,
    );
  });

  test("King sends native tags and returns its message ID", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    global.fetch = mock((url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return Promise.resolve(
        Response.json({ status: "success", data: { message_id: 42 } }),
      );
    }) as unknown as typeof fetch;

    await expect(sendLaneMail("king", message)).resolves.toEqual({
      messageId: "42",
    });
    expect(calls[0].url).toBe("https://kingmailer.org/api/v1/send/message");
    expect(calls[0].init?.headers).toMatchObject({
      "X-Server-API-Key": "king-key",
    });
    expect(JSON.parse(calls[0].init?.body as string)).toEqual({
      from: "2pm <auto@2pm.io>",
      reply_to: "jake+auto@2pm.io",
      to: ["recipient@example.com"],
      subject: "Verification",
      html_body: "<html></html>",
      tag: "2pm-web:verification:abc",
    });
  });

  test("King rejects an API-level failure returned with HTTP 200", async () => {
    global.fetch = mock(() =>
      Promise.resolve(Response.json({ status: "error", data: {} })),
    ) as unknown as typeof fetch;
    await expect(sendLaneMail("king", message)).rejects.toThrow(
      ErrorCode.HTTP_SEND_FAILED,
    );
  });

  test("Maileroo sends native correlation tags and returns its reference ID", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    global.fetch = mock((url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return Promise.resolve(
        Response.json(
          {
            success: true,
            data: { reference_id: "c843204e3af03193bd14f339" },
          },
          { status: 200 },
        ),
      );
    }) as unknown as typeof fetch;

    await expect(sendLaneMail("maileroo", message)).resolves.toEqual({
      messageId: "c843204e3af03193bd14f339",
    });
    expect(calls[0].url).toBe("https://smtp.maileroo.com/api/v2/emails");
    expect(calls[0].init?.headers).toMatchObject({
      authorization: "Bearer maileroo-key",
    });
    expect(JSON.parse(calls[0].init?.body as string)).toEqual({
      from: { address: "auto@2pm.io", display_name: "2pm" },
      reply_to: { address: "jake+auto@2pm.io" },
      to: [{ address: "recipient@example.com" }],
      subject: "Verification",
      html: "<html></html>",
      tags: { correlation: "2pm-web:verification:abc" },
    });
  });

  test("Resend sends encoded correlation tags and an idempotent request", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    global.fetch = mock((url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return Promise.resolve(
        Response.json({ id: "resend-message-42" }, { status: 200 }),
      );
    }) as unknown as typeof fetch;

    await expect(sendLaneMail("resend", message)).resolves.toEqual({
      messageId: "resend-message-42",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.headers).toMatchObject({
      authorization: "Bearer resend-key",
      "Idempotency-Key": "job-42",
    });
    expect(JSON.parse(calls[0].init?.body as string)).toEqual({
      from: "2pm <auto@2pm.io>",
      reply_to: "jake+auto@2pm.io",
      to: ["recipient@example.com"],
      subject: "Verification",
      html: "<html></html>",
      tags: [
        {
          name: "correlation",
          value: Buffer.from(message.tag).toString("base64url"),
        },
      ],
    });
  });

  test("HTTP failures retain only the coded error and numeric status", async () => {
    global.fetch = mock(() =>
      Promise.resolve(new Response("recipient details", { status: 429 })),
    ) as unknown as typeof fetch;
    const failure = await sendLaneMail("maileroo", message).catch((err) => err);
    expect(failure).toMatchObject({
      code: ErrorCode.HTTP_SEND_FAILED,
      context: { cause: "HTTPError", responseCode: 429 },
    });
    expect(JSON.stringify(failure)).not.toContain("recipient details");
  });

  test("invalid provider responses fail without retaining the body", async () => {
    global.fetch = mock(() =>
      Promise.resolve(Response.json({ data: { reference_id: 42 } })),
    ) as unknown as typeof fetch;
    await expect(sendLaneMail("maileroo", message)).rejects.toThrow(
      ErrorCode.HTTP_SEND_FAILED,
    );
  });

  test("Resend rejects a response without a message ID", async () => {
    global.fetch = mock(() =>
      Promise.resolve(Response.json({ id: 42 })),
    ) as unknown as typeof fetch;
    await expect(sendLaneMail("resend", message)).rejects.toThrow(
      ErrorCode.HTTP_SEND_FAILED,
    );
  });
});
