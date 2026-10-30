import { expect, test } from "bun:test";

const ENV = {
  VALKEY_URL: "redis://:secret@localhost:6379",
  BEARER_AUTH_TOKEN: "test",
  MAILPACE_USERNAME: "test",
  MAILPACE_PASSWORD: "test",
  KING_SMTP_USERNAME: "test",
  KING_SMTP_PASSWORD: "test",
  MAILEROO_SMTP_USERNAME: "test",
  MAILEROO_SMTP_PASSWORD: "test",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector",
};

test("Logger.event emits registered events through the real pino logger", () => {
  const script = `
    const { Logger } = await import("./src/lib/log.ts");
    Logger.event("mail.send.sent", { jobId: "job-1", lane: "mailpace", messageId: "m1", attempt: 1 });
    Logger.event("mail.job.failed", { err: "SMTP_SEND_FAILED", code: "SMTP_SEND_FAILED", jobId: "job-1", lane: "mailpace" });
    Logger.event("smtp.pool.configured", { lane: "mailpace", maxConnections: 5, maxMessages: 100 });
    Logger.event("runtime.config.initialized", { values: { "mail-lane": "mailpace" } });
    Logger.event("runtime.config.changed", { diff: "-mailpace\\n+maileroo" });
  `;
  const proc = Bun.spawnSync(["bun", "--bun", "-e", script], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, ...ENV, NODE_ENV: "test" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = proc.stdout.toString();
  expect(proc.stderr.toString()).toBe("");
  expect(proc.exitCode).toBe(0);
  expect(stdout).toContain("mail sent");
  expect(stdout).toContain("mail job failed");
  expect(stdout).toContain("mail.send.sent");
  expect(stdout).toContain("mail.job.failed");
  expect(stdout).toContain("smtp.pool.configured");
  expect(stdout).toContain("smtp pool configured");
  expect(stdout).toContain("runtime config initialized");
  expect(stdout).toContain("mail-lane");
  expect(stdout).toContain("runtime config changed");
  expect(stdout).toContain("diff:\n");
  expect(stdout).not.toContain('diff: "-mailpace\\n+maileroo"');
  expect(stdout).toContain("-mailpace");
  expect(stdout).toContain("+maileroo");
});

test("the fatal backstop reports unhandled rejections and exits nonzero", () => {
  const proc = Bun.spawnSync(
    [
      "bun",
      "--bun",
      "--preload",
      "./src/instrument.ts",
      "-e",
      "Promise.reject(new Error('recipient secret'))",
    ],
    {
      cwd: `${import.meta.dir}/..`,
      env: { ...process.env, ...ENV, NODE_ENV: "test" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const stdout = proc.stdout.toString();
  expect(proc.stderr.toString()).toBe("");
  expect(proc.exitCode).toBe(1);
  expect(stdout).toContain("unhandled promise rejection");
  expect(stdout).toContain("process.promise.rejected");
  expect(stdout).not.toContain("recipient secret");
});
