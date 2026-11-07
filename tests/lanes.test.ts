import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { createServer, type Server, type Socket } from "node:net";

const defaultMailPaceApiUrl = "https://app.mailpace.com/api/v1/send";
const settings = {
  DELIVERY_METHOD: "http",
  MAILPACE_API_URL: defaultMailPaceApiUrl,
  MAILPACE_USERNAME: "lane-user-a",
  MAILPACE_PASSWORD: "lane-pass-a",
  MAILPACE_API_TOKEN: "mailpace-token",
  MAILEROO_SMTP_USERNAME: "lane-user-c",
  MAILEROO_SMTP_PASSWORD: "lane-pass-c",
  MAILEROO_API_KEY: "maileroo-key",
  KING_SMTP_USERNAME: "lane-user-b",
  KING_SMTP_PASSWORD: "lane-pass-b",
};
mock.module("../src/lib/config", () => ({ config: settings }));

const events: { name: string; payload: unknown }[] = [];
mock.module("../src/lib/log", () => ({
  Logger: {
    event: (name: string, payload: unknown) => events.push({ name, payload }),
  },
}));

const { closeLanes, lanes, sendLaneMail } = await import("../src/lib/lanes");
const { ErrorCode } = await import("../src/lib/errors");
const realNodemailer = (await import("nodemailer")).default;
const originalFetch = global.fetch;

const message = {
  jobId: "job-42",
  to: "recipient@example.com",
  subject: "Verification",
  html: "<html></html>",
  tag: "2pm-web:verification:abc",
};

type PoolOptions = {
  host: string;
  port: number;
  pool: boolean;
  maxConnections: number;
  maxMessages: number;
  auth: { user: string; pass: string };
};
const kingPoolOptions = (): PoolOptions =>
  (
    lanes.king.transport as unknown as {
      transporter: { options: PoolOptions };
    }
  ).transporter.options;

describe("HTTP lanes", () => {
  beforeEach(() => {
    settings.DELIVERY_METHOD = "http";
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

  test("smtp remains selectable and keeps provider correlation headers", async () => {
    settings.DELIVERY_METHOD = "smtp";
    const transport = lanes.mailpace.transport;
    const originalSend = transport.sendMail;
    const sent: unknown[] = [];
    transport.sendMail = mock((msg: unknown) => {
      sent.push(msg);
      return Promise.resolve({ messageId: "<smtp@2pm.io>" });
    }) as unknown as typeof transport.sendMail;
    try {
      await expect(sendLaneMail("mailpace", message)).resolves.toEqual({
        messageId: "<smtp@2pm.io>",
      });
      expect(sent[0]).toMatchObject({
        headers: { "X-MailPace-Tags": "2pm-web:verification:abc" },
      });
    } finally {
      transport.sendMail = originalSend;
    }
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
});

describe("King SMTP reserve", () => {
  test("pools with bounded connections and messages", () => {
    const options = kingPoolOptions();
    expect(options.host).toBe("kingmailer.org");
    expect(options.port).toBe(587);
    expect(options.pool).toBe(true);
    expect(options.maxConnections).toBe(5);
    expect(options.maxMessages).toBe(100);
    expect(options.auth.user).toBe("lane-user-b");
  });

  test("emits one safe configuration event per lane", () => {
    expect(events).toEqual([
      {
        name: "smtp.pool.configured",
        payload: { lane: "mailpace", maxConnections: 5, maxMessages: 100 },
      },
      {
        name: "smtp.pool.configured",
        payload: { lane: "king", maxConnections: 5, maxMessages: 100 },
      },
      {
        name: "smtp.pool.configured",
        payload: { lane: "maileroo", maxConnections: 5, maxMessages: 100 },
      },
    ]);
  });
});

// Minimal SMTP sink for the real King transport options retargeted locally.
type Sink = {
  server: Server;
  port: number;
  connections: number;
  closed: number;
  messages: { socket: Socket; body: string }[];
};
const sinks: Sink[] = [];

const startSink = (): Promise<Sink> => {
  const sink: Sink = {
    server: null as unknown as Server,
    port: 0,
    connections: 0,
    closed: 0,
    messages: [],
  };
  const server = createServer((socket) => {
    sink.connections++;
    socket.on("close", () => sink.closed++);
    let buffer = "";
    let dataMode = false;
    let body = "";
    socket.write("220 sink.test ESMTP ready\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        if (dataMode) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end === -1) return;
          sink.messages.push({ socket, body: body + buffer.slice(0, end) });
          buffer = buffer.slice(end + 5);
          dataMode = false;
          body = "";
          socket.write("250 2.0.0 OK queued\r\n");
          continue;
        }
        const lineEnd = buffer.indexOf("\r\n");
        if (lineEnd === -1) return;
        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === "EHLO" || verb === "HELO") {
          socket.write(
            "250-sink.test\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n",
          );
        } else if (verb === "AUTH") {
          socket.write("235 2.7.0 Authentication successful\r\n");
        } else if (verb === "MAIL") {
          socket.write("250 2.1.0 OK\r\n");
        } else if (verb === "RCPT") {
          socket.write(
            line.includes("reject@")
              ? "550 5.1.1 rejected\r\n"
              : "250 2.1.5 OK\r\n",
          );
        } else if (verb === "DATA") {
          dataMode = true;
          socket.write("354 End data with <CR><LF>.<CR><LF>.\r\n");
        } else if (verb === "QUIT") {
          socket.write("221 2.0.0 Bye\r\n");
          socket.end();
        } else {
          socket.write("250 2.0.0 OK\r\n");
        }
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      sink.server = server;
      sink.port = (server.address() as { port: number }).port;
      sinks.push(sink);
      resolve(sink);
    });
  });
};

const waitFor = async (cond: () => boolean, ms = 2000): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return cond();
};

describe("King pooled transport lifecycle", () => {
  const transport = (sink: Sink) =>
    realNodemailer.createTransport({
      ...kingPoolOptions(),
      host: "127.0.0.1",
      port: sink.port,
    });
  const smtpMessage = (to: string, subject: string) => ({
    from: "2pm <auto@2pm.io>",
    to,
    subject,
    html: "<html></html>",
  });

  test("sequential sends reuse one connection and close drains it", async () => {
    const sink = await startSink();
    const t = transport(sink);
    for (let i = 0; i < 3; i++) {
      const info = await t.sendMail(smtpMessage("ok@sink.test", `reuse-${i}`));
      expect(info.messageId).toContain("@");
    }
    expect(sink.messages.length).toBe(3);
    expect(sink.connections).toBe(1);
    expect(new Set(sink.messages.map((m) => m.socket)).size).toBe(1);
    t.close();
    expect(await waitFor(() => sink.closed === 1)).toBe(true);
  });

  test("a 550 fails one message; the pool replaces the connection", async () => {
    const sink = await startSink();
    const t = transport(sink);
    await expect(
      t.sendMail(smtpMessage("reject@sink.test", "bounce")),
    ).rejects.toMatchObject({ responseCode: 550 });
    const info = await t.sendMail(smtpMessage("ok@sink.test", "still-alive"));
    expect(info.messageId).toContain("@");
    expect(sink.connections).toBe(2);
    t.close();
  });
});

afterAll(() => {
  global.fetch = originalFetch;
  closeLanes();
  for (const sink of sinks) sink.server.close();
});
