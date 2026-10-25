import { diag, DiagConsoleLogger, DiagLogLevel } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { IORedisInstrumentation } from "@opentelemetry/instrumentation-ioredis";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { pino } from "pino";
import { wrapFetch } from "./lib/otel";
import { config } from "./lib/config";

// Preloaded ahead of the app (bun --preload): the SDK registers before any
// app module loads. start() installs the global provider, ALS context
// manager, and W3C propagator - all three are required for inject/extract
// to work. Export failures are silent without a diag logger.
if (config.OTEL_ENABLED) {
  diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.ERROR);
  wrapFetch();
  new NodeSDK({
    resource: resourceFromAttributes({
      "service.name": config.OTEL_SERVICE_NAME,
    }),
    traceExporter: new OTLPTraceExporter({
      url: `${config.OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces`,
    }),
    // requireParentSpan: bullmq's constant poll commands carry no parent
    // and must not spam traces; in-span commands (suppression checks) do
    instrumentations: [new IORedisInstrumentation({ requireParentSpan: true })],
  }).start();
  pino().info(
    { endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT },
    "otel traces enabled",
  );
}
