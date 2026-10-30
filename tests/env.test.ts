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
    expect(rows.LOG_LEVEL.display).toBe("info");
    expect(rows.DELIVERY_METHOD.display).toBe("smtp");
    expect(rows.MAIL_LANE.display).toBe("mailpace");
    expect(rows.OTEL_RESOURCE_ATTRIBUTES.display).toBe("");
  });

  test("requires an API credential only for the selected HTTP lane", () => {
    const env = {
      ...VALID,
      DELIVERY_METHOD: "http",
      MAIL_LANE: "maileroo",
    };
    const missing = buildEnvReport(env);
    expect(missing.ok).toBe(false);
    expect(missing.errors.join("; ")).toContain("MAILEROO_API_KEY");

    const configured = buildEnvReport({
      ...env,
      MAILEROO_API_KEY: "maileroo-api-secret",
    });
    expect(configured.ok).toBe(true);
    expect(renderEnvReport(configured).includes("maileroo-api-secret")).toBe(
      false,
    );

    const king = buildEnvReport({
      ...VALID,
      DELIVERY_METHOD: "http",
      MAIL_LANE: "king",
    });
    expect(king.ok).toBe(false);
    expect(king.errors.join("; ")).toContain("not supported for the king lane");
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
