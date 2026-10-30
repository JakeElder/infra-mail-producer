import type { EventName } from "./events";

export const ErrorCode = {
  QUEUE_ADD_FAILED: "QUEUE_ADD_FAILED",
  INTAKE_SUPPRESSION_FAILED: "INTAKE_SUPPRESSION_FAILED",
  WORKER_SUPPRESSION_FAILED: "WORKER_SUPPRESSION_FAILED",
  SMTP_SEND_FAILED: "SMTP_SEND_FAILED",
  HTTP_SEND_FAILED: "HTTP_SEND_FAILED",
  JOB_PROCESS_FAILED: "JOB_PROCESS_FAILED",
  SHUTDOWN_FAILED: "SHUTDOWN_FAILED",
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

type ErrorDefinition = {
  event: EventName;
  status?: number;
  clientMessage?: string;
  context: object;
};

export const ERRORS = {
  [ErrorCode.QUEUE_ADD_FAILED]: {
    event: "mail.enqueue.failed",
    status: 503,
    clientMessage: "queue unavailable",
    context: {} as { operation: "queue.add"; cause: string },
  },
  [ErrorCode.INTAKE_SUPPRESSION_FAILED]: {
    event: "mail.enqueue.failed",
    status: 503,
    clientMessage: "queue unavailable",
    context: {} as { operation: "suppression.check"; cause: string },
  },
  [ErrorCode.WORKER_SUPPRESSION_FAILED]: {
    event: "mail.job.failed",
    context: {} as { cause: string },
  },
  [ErrorCode.SMTP_SEND_FAILED]: {
    event: "mail.job.failed",
    context: {} as {
      cause: string;
      smtpCode?: string;
      responseCode?: number;
    },
  },
  [ErrorCode.HTTP_SEND_FAILED]: {
    event: "mail.job.failed",
    context: {} as { cause: string; responseCode?: number },
  },
  [ErrorCode.JOB_PROCESS_FAILED]: {
    event: "mail.job.failed",
    context: {} as { cause: string },
  },
  [ErrorCode.SHUTDOWN_FAILED]: {
    event: "process.shutdown.failed",
    context: {} as { stage: string; cause: string },
  },
} as const satisfies Record<ErrorCode, ErrorDefinition>;

/** One coded error type; the registry owns policy and safe context. */
export class AppError<C extends ErrorCode = ErrorCode> extends Error {
  constructor(
    readonly code: C,
    readonly context: (typeof ERRORS)[C]["context"],
  ) {
    super(code);
    this.name = "AppError";
  }
}

export const errorClass = (err: unknown): string => {
  if (!(err instanceof Error)) return "NonError";
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(err.name) ? err.name : "Error";
};

export const queueError = (
  operation: "queue.add" | "suppression.check",
  err: unknown,
): AppError =>
  new AppError(
    operation === "queue.add"
      ? ErrorCode.QUEUE_ADD_FAILED
      : ErrorCode.INTAKE_SUPPRESSION_FAILED,
    { operation, cause: errorClass(err) },
  );

export const jobError = (err: unknown): AppError =>
  err instanceof AppError
    ? err
    : new AppError(ErrorCode.JOB_PROCESS_FAILED, {
        cause: errorClass(err),
      });

export const httpError = (err: unknown): AppError =>
  err instanceof AppError
    ? err
    : new AppError(ErrorCode.HTTP_SEND_FAILED, { cause: errorClass(err) });

export const smtpError = (err: unknown): AppError => {
  if (err instanceof AppError) return err;
  const candidate = (err ?? {}) as {
    code?: unknown;
    responseCode?: unknown;
  };
  const smtpCode =
    typeof candidate.code === "number" ||
    (typeof candidate.code === "string" &&
      /^[A-Z][A-Z0-9_]{0,63}$/.test(candidate.code))
      ? String(candidate.code)
      : undefined;
  return new AppError(ErrorCode.SMTP_SEND_FAILED, {
    cause: errorClass(err),
    ...(smtpCode ? { smtpCode } : {}),
    ...(typeof candidate.responseCode === "number" &&
    Number.isInteger(candidate.responseCode) &&
    candidate.responseCode >= 100 &&
    candidate.responseCode <= 599
      ? { responseCode: candidate.responseCode }
      : {}),
  });
};
