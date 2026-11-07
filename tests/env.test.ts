import { describe, expect, test } from "bun:test";
import { buildEnvReport, renderEnvReport } from "../src/lib/env";

const VALID = {
  VALKEY_URL: "redis://:secret@10.10.0.150:6379",
  BEARER_AUTH_TOKEN: "mailer-secret",
  MAILPACE_USERNAME: "mailpace-user",
  MAILPACE_PASSWORD: "mailpace-pass",
  KING_SMTP_USERNAME: "king-user",
  KING_SMTP_PASSWORD: "king-pass",
  MAILEROO_SMTP_USERNAME: "maileroo-user",
  MAILEROO_SMTP_PASSWORD: "maileroo-pass",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://10.10.0.141:4318",
};

describe("env report", () => {
  test("masks credentials and materializes defaults", () => {
    const report = buildEnvReport(VALID);
    const rows = Object.fromEntries(report.rows.map((row) => [row.key, row]));
    expect(report.ok).toBe(true);
    expect(rows.VALKEY_URL.display).toBe("redis://:****@10.10.0.150:6379");
    expect(rows.BEARER_AUTH_TOKEN.display).toBe("[set, 13 chars]");
    expect(rows.MAILPACE_PASSWORD.display).toBe("[set, 13 chars]");
    expect(rows.MAILEROO_SMTP_PASSWORD.display).toBe("[set, 13 chars]");
    expect(rows.PORT).toEqual({
      key: "PORT",
      display: "8080",
      source: "default",
    });
    expect(rows.WORKER_CONCURRENCY).toEqual({
      key: "WORKER_CONCURRENCY",
      display: "5",
      source: "default",
    });
    expect(rows.LOG_LEVEL.display).toBe("info");
    expect(rows.DELIVERY_METHOD.display).toBe("smtp");
    expect(rows.MAILPACE_API_URL).toEqual({
      key: "MAILPACE_API_URL",
      display: "https://app.mailpace.com/api/v1/send",
      source: "default",
    });
    expect(rows.RUNTIME_CONFIG_BACKEND.display).toBe("file");
    expect(rows.RUNTIME_CONFIG_NAMESPACE.display).toBe("infra-mail-producer");
    expect(rows.OTEL_RESOURCE_ATTRIBUTES.display).toBe("");
  });

  test("rejects worker concurrency outside the integer 1-100 range", () => {
    for (const invalid of ["0", "abc", "2.5", "101"]) {
      const report = buildEnvReport({ ...VALID, WORKER_CONCURRENCY: invalid });
      expect(report.ok).toBe(false);
      expect(report.errors.join("; ")).toContain("WORKER_CONCURRENCY");
    }
    expect(buildEnvReport({ ...VALID, WORKER_CONCURRENCY: "12" }).ok).toBe(
      true,
    );
  });

  test("requires API credentials for both runtime-selectable HTTP lanes", () => {
    const env = {
      ...VALID,
      DELIVERY_METHOD: "http",
    };
    const missing = buildEnvReport(env);
    expect(missing.ok).toBe(false);
    expect(missing.errors.join("; ")).toContain("MAILEROO_API_KEY");

    const configured = buildEnvReport({
      ...env,
      MAILPACE_API_TOKEN: "mailpace-api-secret",
      MAILEROO_API_KEY: "maileroo-api-secret",
    });
    expect(configured.ok).toBe(true);
    const output = renderEnvReport(configured);
    expect(output.includes("mailpace-api-secret")).toBe(false);
    expect(output.includes("maileroo-api-secret")).toBe(false);
  });

  test("requires and masks the Valkey runtime config DSN", () => {
    const missing = buildEnvReport({
      ...VALID,
      RUNTIME_CONFIG_BACKEND: "valkey",
    });
    expect(missing.ok).toBe(false);
    expect(missing.errors.join("; ")).toContain("RUNTIME_CONFIG_VALKEY_DSN");

    const configured = buildEnvReport({
      ...VALID,
      RUNTIME_CONFIG_BACKEND: "valkey",
      RUNTIME_CONFIG_VALKEY_DSN: "valkey://reader:secret@10.10.0.160:6379/0",
    });
    expect(configured.ok).toBe(true);
    expect(renderEnvReport(configured)).toContain(
      "valkey://reader:****@10.10.0.160:6379/0",
    );
  });

  test("reports missing values without throwing or leaking secrets", () => {
    const report = buildEnvReport({});
    expect(report.ok).toBe(false);
    expect(report.rows.find((row) => row.key === "VALKEY_URL")?.source).toBe(
      "missing",
    );
    const output = renderEnvReport(buildEnvReport(VALID));
    for (const secret of [
      "secret",
      "mailer-secret",
      "mailpace-user",
      "mailpace-pass",
      "king-user",
      "king-pass",
      "maileroo-user",
      "maileroo-pass",
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain("redis://:****@10.10.0.150:6379");
  });
});
