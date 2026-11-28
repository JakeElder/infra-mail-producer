import {
  bool,
  cleanEnv,
  EnvError,
  makeValidator,
  port,
  str,
  type ValidatorSpec,
} from "envalid";

const maskDsn = (value: string): string =>
  value.replace(/(\/\/[^:/]*:)[^@]*@/, "$1****@");
const maskToken = (value: string): string => `[set, ${value.length} chars]`;

// Concurrency is bounded by Bun's process-global fetch pool: 256 in-flight
// requests (BUN_CONFIG_MAX_HTTP_REQUESTS). Keep WORKER_CONCURRENCY at or
// below it or jobs queue invisibly.
const traceDomainPrefix = makeValidator<string>((input) => {
  if (!input.trim()) throw new EnvError("must not be empty");
  return input;
});

const workerConcurrency = makeValidator<number>((input) => {
  const value = Number(input);
  if (!Number.isInteger(value) || value < 1 || value > 256) {
    throw new EnvError(
      `Invalid worker concurrency "${input}": expected an integer 1-256`,
    );
  }
  return value;
});

/** Env validators and display masking share one declaration site. */
export const SPEC = {
  VALKEY_URL: { validator: str(), mask: maskDsn },
  BEARER_AUTH_TOKEN: { validator: str(), mask: maskToken },
  RUNTIME_CONFIG_BACKEND: {
    validator: str({ default: "file", choices: ["file", "valkey"] }),
  },
  RUNTIME_CONFIG_FILE: {
    validator: str({ default: "./runtime.config.json" }),
  },
  RUNTIME_CONFIG_VALKEY_DSN: {
    validator: str({ default: "" }),
    mask: maskDsn,
  },
  RUNTIME_CONFIG_NAMESPACE: {
    validator: str({ default: "infra-mail-producer" }),
  },
  ESP_DOUBLE_API_TOKEN: { validator: str({ default: "" }), mask: maskToken },
  ESP_DOUBLE_API_URL: { validator: str({ default: "" }) },
  MAILPACE_API_TOKEN: { validator: str({ default: "" }), mask: maskToken },
  X_2PM_WEB_MAILPACE_API_TOKEN: {
    validator: str({ default: "" }),
    mask: maskToken,
  },
  MAILPACE_API_URL: {
    validator: str({ default: "https://app.mailpace.com/api/v1/send" }),
  },
  KING_SMTP_API_KEY: { validator: str({ default: "" }), mask: maskToken },
  MAILEROO_API_KEY: { validator: str({ default: "" }), mask: maskToken },
  RESEND_API_KEY: { validator: str({ default: "" }), mask: maskToken },
  X_2PM_WEB_KING_SMTP_API_KEY: {
    validator: str({ default: "" }),
    mask: maskToken,
  },
  X_2PM_WEB_MAILEROO_API_KEY: {
    validator: str({ default: "" }),
    mask: maskToken,
  },
  X_2PM_WEB_RESEND_API_KEY: {
    validator: str({ default: "" }),
    mask: maskToken,
  },
  CHAISOT_WEB_MAILPACE_API_TOKEN: {
    validator: str({ default: "" }),
    mask: maskToken,
  },
  CHAISOT_WEB_KING_SMTP_API_KEY: {
    validator: str({ default: "" }),
    mask: maskToken,
  },
  CHAISOT_WEB_MAILEROO_API_KEY: {
    validator: str({ default: "" }),
    mask: maskToken,
  },
  CHAISOT_WEB_RESEND_API_KEY: {
    validator: str({ default: "" }),
    mask: maskToken,
  },
  OTEL_ENABLED: { validator: bool({ default: false }) },
  OTEL_SERVICE_NAME: { validator: str({ default: "infra-mail-producer" }) },
  OTEL_EXPORTER_OTLP_ENDPOINT: { validator: str() },
  OTEL_BAGGAGE_EGRESS_HOSTS: { validator: str({ default: "" }) },
  OTEL_RESOURCE_ATTRIBUTES: { validator: str({ default: "" }) },
  TELEMETRY_TRACE_DOMAIN_PREFIX: {
    validator: traceDomainPrefix({ default: "2pm-trace" }),
  },
  PORT: { validator: port({ default: 8080 }) },
  WORKER_CONCURRENCY: { validator: workerConcurrency({ default: 5 }) },
  LOG_LEVEL: { validator: str({ default: "info" }) },
} satisfies Record<
  string,
  { validator: ValidatorSpec<unknown>; mask?: (value: string) => string }
>;

export const VALIDATORS = Object.fromEntries(
  Object.entries(SPEC).map(([key, entry]) => [key, entry.validator]),
) as { [K in keyof typeof SPEC]: (typeof SPEC)[K]["validator"] };

type DeliveryEnv = {
  ESP_DOUBLE_API_TOKEN?: string;
  ESP_DOUBLE_API_URL?: string;
  MAILPACE_API_TOKEN?: string;
  TELEMETRY_TRACE_DOMAIN_PREFIX?: string;
  KING_SMTP_API_KEY?: string;
  MAILEROO_API_KEY?: string;
  RESEND_API_KEY?: string;
  RUNTIME_CONFIG_BACKEND?: string;
  RUNTIME_CONFIG_VALKEY_DSN?: string;
};

export const deliveryConfigErrors = (
  env: DeliveryEnv,
  rawEnv: DeliveryEnv = env,
): string[] => {
  const errors: string[] = [];
  if (
    rawEnv.TELEMETRY_TRACE_DOMAIN_PREFIX !== undefined &&
    !rawEnv.TELEMETRY_TRACE_DOMAIN_PREFIX.trim()
  ) {
    errors.push("TELEMETRY_TRACE_DOMAIN_PREFIX: must not be empty");
  }
  if (
    env.RUNTIME_CONFIG_BACKEND === "valkey" &&
    !env.RUNTIME_CONFIG_VALKEY_DSN
  ) {
    errors.push(
      "RUNTIME_CONFIG_VALKEY_DSN: required when RUNTIME_CONFIG_BACKEND=valkey",
    );
  }
  for (const [key, httpLane] of [
    ["MAILPACE_API_TOKEN", "mailpace"],
    ["KING_SMTP_API_KEY", "king"],
    ["MAILEROO_API_KEY", "maileroo"],
    ["RESEND_API_KEY", "resend"],
  ] as const) {
    if (!env[key]) {
      errors.push(`${key}: required for the ${httpLane} HTTP lane`);
    }
  }
  return errors;
};

export type EnvReportRow = {
  key: string;
  display: string;
  source: "env" | "default" | "missing";
};
export type EnvReport = { ok: boolean; rows: EnvReportRow[]; errors: string[] };

/** Build a masked report without throwing, even when validation fails. */
export const buildEnvReport = (
  env: Record<string, string | undefined> = process.env,
): EnvReport => {
  const errors: string[] = [];
  try {
    cleanEnv(env, VALIDATORS, {
      reporter: ({ errors: errs }) => {
        const messages = Object.entries(errs).map(([key, err]) => {
          const detail =
            err instanceof Error && err.constructor.name === "EnvMissingError"
              ? "required but not set"
              : err instanceof Error
                ? err.message
                : String(err);
          return `${key}: ${detail}`;
        });
        if (messages.length > 0) throw new Error(messages.join("; "));
      },
    });
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
  errors.push(...deliveryConfigErrors(env));

  const rows = Object.entries(SPEC).map(([key, entry]) => {
    const mask = (entry as { mask?: (value: string) => string }).mask;
    if (env[key] !== undefined && env[key] !== "") {
      const value = env[key]!;
      return {
        key,
        display: mask ? mask(value) : value,
        source: "env" as const,
      };
    }
    let fallback: unknown;
    try {
      fallback = cleanEnv(
        {},
        { [key]: entry.validator },
        { reporter: () => {} },
      )[key];
    } catch {
      fallback = undefined;
    }
    if (fallback !== undefined) {
      return {
        key,
        display: String(fallback),
        source: "default" as const,
      };
    }
    return { key, display: "(not set)", source: "missing" as const };
  });
  return { ok: errors.length === 0, rows, errors };
};

export const renderEnvReport = (
  report: EnvReport,
  opts: { color?: boolean } = {},
): string => {
  const paint = (value: string, code: number): string =>
    opts.color ? `\x1b[${code}m${value}\x1b[0m` : value;
  const width = Math.max(...report.rows.map((row) => row.key.length));
  return report.rows
    .map((row) => {
      const line = `${row.key.padEnd(width)}  ${row.source.padEnd(7)}  ${row.display}`;
      if (row.source === "env") return paint(line, 34);
      if (row.source === "default") return paint(line, 90);
      return paint(line, 31);
    })
    .join("\n");
};
