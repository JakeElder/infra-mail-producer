import { SpanStatusCode, type Span } from "@opentelemetry/api";
import { AppError, ERRORS, errorClass, ErrorCode } from "./errors";
import type { FailurePayload } from "./events";
import { Logger } from "./log";

/** Record only the coded error; raw provider errors never enter telemetry. */
export const recordFailure = (span: Span, err: unknown): void => {
  span.recordException(
    err instanceof AppError ? err : new Error("UNEXPECTED_FAILURE"),
  );
  span.setStatus({ code: SpanStatusCode.ERROR });
};

export const logFailure = (
  err: unknown,
  fields: Partial<FailurePayload> = {},
  log: Pick<typeof Logger, "event"> = Logger,
): void => {
  if (err instanceof AppError) {
    const definition = ERRORS[err.code as ErrorCode];
    log.event(definition.event, {
      err: err.message,
      code: err.code,
      ...err.context,
      ...fields,
    });
    return;
  }
  log.event("server.request.failed", {
    err: "UNEXPECTED_FAILURE",
    cause: errorClass(err),
    ...fields,
  });
};

export const httpFailure = (
  err: unknown,
  log: Pick<typeof Logger, "event"> = Logger,
  fields: Partial<FailurePayload> = {},
): { status: 500 | 503; message: string } => {
  logFailure(err, fields, log);
  if (err instanceof AppError) {
    const definition = ERRORS[err.code as ErrorCode];
    if (
      "status" in definition &&
      definition.status === 503 &&
      "clientMessage" in definition
    ) {
      return { status: 503, message: definition.clientMessage };
    }
  }
  return { status: 500, message: "internal error" };
};
