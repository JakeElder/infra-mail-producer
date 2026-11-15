import { diag, DiagConsoleLogger, DiagLogLevel } from "@opentelemetry/api";
import { BaggageLogRecordProcessor } from "@opentelemetry/baggage-log-record-processor";
import { BaggageSpanProcessor } from "@opentelemetry/baggage-span-processor";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { IORedisInstrumentation } from "@opentelemetry/instrumentation-ioredis";
import { PinoInstrumentation } from "@opentelemetry/instrumentation-pino";
import {
  envDetector,
  hostDetector,
  processDetector,
  resourceFromAttributes,
} from "@opentelemetry/resources";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import {
  AggregationTemporality,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";
import { wrapFetch } from "./lib/otel";
import { baggageEgressAllowed } from "./lib/baggage-egress";
import { config } from "./lib/config";
import { isE2EBaggageKey } from "./lib/e2e-baggage";
import { buildEnvReport } from "./lib/env";
import { Logger } from "./lib/log";

// Preload registers providers before any app module initializes a driver.
let sdk: NodeSDK | undefined;
if (config.OTEL_ENABLED) {
  diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.ERROR);
  wrapFetch({ allowsBaggageEgress: baggageEgressAllowed });
  sdk = new NodeSDK({
    resource: resourceFromAttributes({
      "service.name": config.OTEL_SERVICE_NAME,
      "deployment.environment.name": process.env.NODE_ENV ?? "development",
      "oo.stream": "apps",
    }),
    // Later detectors win, so explicit env resource attributes are last.
    resourceDetectors: [hostDetector, processDetector, envDetector],
    // Providing readers or processors disables exporter auto-configuration.
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({
          url: `${config.OTEL_EXPORTER_OTLP_ENDPOINT}/v1/metrics`,
          temporalityPreference: AggregationTemporality.CUMULATIVE,
        }),
        exportIntervalMillis: 15_000,
      }),
    ],
    spanProcessors: [
      new BaggageSpanProcessor(isE2EBaggageKey),
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({
          url: `${config.OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces`,
        }),
      }),
    ],
    logRecordProcessors: [
      new BaggageLogRecordProcessor(isE2EBaggageKey),
      new BatchLogRecordProcessor({
        exporter: new OTLPLogExporter({
          url: `${config.OTEL_EXPORTER_OTLP_ENDPOINT}/v1/logs`,
        }),
      }),
    ],
    // requireParentSpan avoids a trace for every BullMQ polling command.
    instrumentations: [
      new IORedisInstrumentation({
        requireParentSpan: true,
        // Command args contain recipients and complete queue jobs.
        dbStatementSerializer: (command) => command,
      }),
      new PinoInstrumentation(),
    ],
  });
  sdk.start();
  Logger.info(
    { endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT },
    "otel traces and metrics enabled",
  );
}

export const shutdownTelemetry = async (): Promise<void> => {
  if (sdk) await sdk.shutdown();
};

let fatalStarted = false;
const fatal = (
  event: "process.exception.fatal" | "process.promise.rejected",
  err: unknown,
): void => {
  if (fatalStarted) return;
  fatalStarted = true;
  process.exitCode = 1;
  const timeout = setTimeout(() => process.exit(1), 3_000);
  const done = () => {
    clearTimeout(timeout);
    process.exit(1);
  };
  try {
    Logger.event(event, { err: "UNEXPECTED_FAILURE" });
  } catch {
    // logging failure cannot prevent the fatal exit
  }
  const flushAndExit = async () => {
    try {
      await Logger.flush();
    } catch {
      // the bounded fatal exit still takes precedence
    }
    await shutdownTelemetry();
    done();
  };
  void flushAndExit();
};

process.on("uncaughtException", (err) => fatal("process.exception.fatal", err));
process.on("unhandledRejection", (err) =>
  fatal("process.promise.rejected", err),
);

const report = buildEnvReport();
Logger.info(
  {
    port: config.PORT,
    env: Object.fromEntries(
      report.rows.map((row) => [
        row.key,
        { value: row.display, source: row.source },
      ]),
    ),
  },
  "starting",
);
