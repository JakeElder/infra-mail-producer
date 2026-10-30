import { afterAll, describe, expect, mock, test } from "bun:test";
import { createServer, type Server, type Socket } from "node:net";

mock.module("../src/lib/config", () => ({
  config: {
    MAILPACE_USERNAME: "lane-user-a",
    MAILPACE_PASSWORD: "lane-pass-a",
    KING_SMTP_USERNAME: "lane-user-b",
    KING_SMTP_PASSWORD: "lane-pass-b",
    MAILEROO_SMTP_USERNAME: "lane-user-c",
    MAILEROO_SMTP_PASSWORD: "lane-pass-c",
  },
}));

const events: { name: string; payload: unknown }[] = [];
mock.module("../src/lib/log", () => ({
  Logger: {
    event: (name: string, payload: unknown) => events.push({ name, payload }),
  },
}));

const { lanes } = await import("../src/lib/lanes");
const realNodemailer = (await import("nodemailer")).default;

type PoolOptions = {
  host: string;
  port: number;
  pool: boolean;
  maxConnections: number;
  maxMessages: number;
  auth: { user: string; pass: string };
};
const poolOptions = (lane: keyof typeof lanes): PoolOptions =>
  (
    lanes[lane].transport as unknown as {
      transporter: { options: PoolOptions };
    }
  ).transporter.options;

// Minimal SMTP sink: enough protocol for a pooled transport to AUTH and
// deliver, while counting connections, closed sockets, and messages.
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
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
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

describe("lane pool options", () => {
  test("all lanes pool with bounded connections and messages", () => {
    const mailpace = poolOptions("mailpace");
    expect(mailpace.host).toBe("smtp.mailpace.com");
    expect(mailpace.port).toBe(587);
    expect(mailpace.pool).toBe(true);
    expect(mailpace.maxConnections).toBe(5);
    expect(mailpace.maxMessages).toBe(100);
    expect(mailpace.auth.user).toBe("lane-user-a");

    const king = poolOptions("king");
    expect(king.host).toBe("kingmailer.org");
    expect(king.pool).toBe(true);
    expect(king.auth.user).toBe("lane-user-b");

    const maileroo = poolOptions("maileroo");
    expect(maileroo.host).toBe("smtp.maileroo.com");
    expect(maileroo.port).toBe(587);
    expect(maileroo.pool).toBe(true);
    expect(maileroo.maxConnections).toBe(5);
    expect(maileroo.maxMessages).toBe(100);
    expect(maileroo.auth.user).toBe("lane-user-c");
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

describe("pooled transport lifecycle", () => {
  // The lane's real options, retargeted at a local sink.
  const transport = (sink: Sink) =>
    realNodemailer.createTransport({
      ...poolOptions("mailpace"),
      host: "127.0.0.1",
      port: sink.port,
    });
  const message = (to: string, subject: string) => ({
    from: "2pm <auto@2pm.io>",
    to,
    subject,
    html: "<html></html>",
  });

  test("sequential sends reuse one connection and close drains it", async () => {
    const sink = await startSink();
    const t = transport(sink);
    for (let i = 0; i < 3; i++) {
      const info = await t.sendMail(message("ok@sink.test", `reuse-${i}`));
      expect(info.messageId).toContain("@");
    }
    expect(sink.messages.length).toBe(3);
    expect(sink.connections).toBe(1);
    expect(new Set(sink.messages.map((m) => m.socket)).size).toBe(1);
    // SMTPConnection.close() ends the socket without a QUIT command.
    t.close();
    expect(await waitFor(() => sink.closed === 1)).toBe(true);
  });

  test("a 550 fails one message; the pool replaces the connection", async () => {
    const sink = await startSink();
    const t = transport(sink);
    await expect(
      t.sendMail(message("reject@sink.test", "bounce")),
    ).rejects.toMatchObject({ responseCode: 550 });
    const info = await t.sendMail(message("ok@sink.test", "still-alive"));
    expect(info.messageId).toContain("@");
    expect(sink.connections).toBe(2);
    t.close();
  });

  test("close rejects new sends", async () => {
    const sink = await startSink();
    const t = transport(sink);
    await t.sendMail(message("ok@sink.test", "before-close"));
    t.close();
    expect(await waitFor(() => sink.closed === 1)).toBe(true);
    await expect(
      t.sendMail(message("ok@sink.test", "after-close")),
    ).rejects.toThrow(/pool was closed/);
  });
});

afterAll(() => {
  for (const sink of sinks) sink.server.close();
});
