import { describe, expect, test } from "bun:test";
import { buildEnvReport, renderEnvReport } from "../src/lib/env";

const VALID = {
  VALKEY_URL: "redis://:secret@10.10.0.150:6379",
  BEARER_AUTH_TOKEN: "mailer-secret",
  MAILPACE_API_TOKEN: "mailpace-api-secret",
  KING_SMTP_API_KEY: "king-api-secret",
  MAILEROO_API_KEY: "maileroo-api-secret",
  RESEND_API_KEY: "resend-api-secret",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://10.10.0.141:4318",
};

describe("env report", () => {
  test("masks credentials and materializes defaults", () => {
    const report = buildEnvReport(VALID);
    const rows = Object.fromEntries(report.rows.map((row) => [row.key, row]));
    expect(report.ok).toBe(true);
    expect(rows.VALKEY_URL.display).toBe("redis://:****@10.10.0.150:6379");
    expect(rows.BEARER_AUTH_TOKEN.display).toBe("[set, 13 chars]");
    expect(rows.MAILPACE_API_TOKEN.display).toBe("[set, 19 chars]");
    expect(rows.MAILEROO_API_KEY.display).toBe("[set, 19 chars]");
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
    expect(rows.ESP_DOUBLE_API_URL).toEqual({
      key: "ESP_DOUBLE_API_URL",
      display: "",
      source: "default",
    });
    expect(rows.ESP_DOUBLE_API_TOKEN.source).toBe("default");
    expect(rows.MAILPACE_API_URL).toEqual({
      key: "MAILPACE_API_URL",
      display: "https://app.mailpace.com/api/v1/send",
      source: "default",
    });
    expect(rows.RUNTIME_CONFIG_BACKEND.display).toBe("file");
    expect(rows.RUNTIME_CONFIG_NAMESPACE.display).toBe("infra-mail-producer");
    expect(rows.OTEL_RESOURCE_ATTRIBUTES.display).toBe("");
    expect(rows.TELEMETRY_TRACE_DOMAIN_PREFIX).toEqual({
      key: "TELEMETRY_TRACE_DOMAIN_PREFIX",
      display: "2pm-trace",
      source: "default",
    });
  });

  test("rejects a blank trace domain prefix", () => {
    const report = buildEnvReport({
      ...VALID,
      TELEMETRY_TRACE_DOMAIN_PREFIX: " \t",
    });
    expect(report.ok).toBe(false);
    expect(report.errors.join("; ")).toContain("TELEMETRY_TRACE_DOMAIN_PREFIX");
  });

  test("rejects worker concurrency outside the integer 1-256 range", () => {
    for (const invalid of ["0", "abc", "2.5", "257"]) {
      const report = buildEnvReport({ ...VALID, WORKER_CONCURRENCY: invalid });
      expect(report.ok).toBe(false);
      expect(report.errors.join("; ")).toContain("WORKER_CONCURRENCY");
    }
    expect(buildEnvReport({ ...VALID, WORKER_CONCURRENCY: "12" }).ok).toBe(
      true,
    );
    expect(buildEnvReport({ ...VALID, WORKER_CONCURRENCY: "200" }).ok).toBe(
      true,
    );
  });

  test("requires API credentials for every HTTP lane", () => {
    for (const key of [
      "MAILPACE_API_TOKEN",
      "KING_SMTP_API_KEY",
      "MAILEROO_API_KEY",
      "RESEND_API_KEY",
    ]) {
      const report = buildEnvReport({ ...VALID, [key]: "" });
      expect(report.ok).toBe(false);
      expect(report.errors.join("; ")).toContain(key);
    }
    const output = renderEnvReport(buildEnvReport(VALID));
    for (const secret of [
      "mailpace-api-secret",
      "king-api-secret",
      "maileroo-api-secret",
      "resend-api-secret",
    ]) {
      expect(output.includes(secret)).toBe(false);
    }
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
      "mailpace-api-secret",
      "king-api-secret",
      "maileroo-api-secret",
      "resend-api-secret",
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain("redis://:****@10.10.0.150:6379");
  });
});
