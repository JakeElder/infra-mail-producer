import { createHash } from "node:crypto";
import type { Span } from "@opentelemetry/api";
import { correlationID } from "./correlation";

export const DEFAULT_TRACE_DOMAIN_PREFIX = "2pm-trace";

/** Assign a stable identifier to one of 10,000 deterministic trace cohorts. */
export const traceSampleBucket = (
  stableID: string,
  domainPrefix = DEFAULT_TRACE_DOMAIN_PREFIX,
): number => {
  const digest = createHash("sha256")
    .update(`${domainPrefix}-v1:${stableID}`, "utf8")
    .digest();
  return Number(digest.readBigUInt64BE(0) % 10_000n);
};

/** Stamp mail roots without retaining the correlation ID as an attribute. */
export const setMailTraceSampling = (
  span: Span,
  correlationTag?: string,
  domainPrefix = DEFAULT_TRACE_DOMAIN_PREFIX,
): void => {
  const stableID = correlationID(correlationTag) ?? span.spanContext().traceId;
  span.setAttributes({
    "telemetry.class": "mail",
    "telemetry.sample.bucket": traceSampleBucket(stableID, domainPrefix),
  });
};
