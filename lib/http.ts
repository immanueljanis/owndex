export type ErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "UNKNOWN_MINT"
  | "AMOUNT_TOO_SMALL"
  | "NO_ROUTE"
  | "SPONSOR_LIMIT"
  | "RATE_LIMITED"
  | "GUARD_REJECTED"
  | "ORDER_NOT_FOUND"
  | "ORDER_EXPIRED"
  | "TX_MISMATCH"
  | "INSUFFICIENT_FUNDS"
  | "UPSTREAM_ERROR"
  | "CONFIG_MISSING"
  | "INTERNAL";

export const STATUS: Record<ErrorCode, number> = {
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  UNKNOWN_MINT: 400,
  AMOUNT_TOO_SMALL: 400,
  NO_ROUTE: 409,
  SPONSOR_LIMIT: 429,
  RATE_LIMITED: 429,
  GUARD_REJECTED: 422,
  ORDER_NOT_FOUND: 404,
  ORDER_EXPIRED: 410,
  TX_MISMATCH: 400,
  INSUFFICIENT_FUNDS: 400,
  UPSTREAM_ERROR: 502,
  CONFIG_MISSING: 500,
  INTERNAL: 500,
};

export class AppError extends Error {
  code: ErrorCode;

  constructor(code: ErrorCode, message?: string) {
    super(message ?? code);
    this.name = "AppError";
    this.code = code;
  }
}

export function json(data: unknown, init?: ResponseInit): Response {
  return Response.json(data, init);
}

/**
 * Maps any thrown value to the error body `{ error: { code, message } }`.
 * An unknown error logs its name only and returns a fixed INTERNAL message,
 * so no internal detail reaches the client or the log.
 */
export function toResponse(err: unknown): Response {
  if (err instanceof AppError) {
    return json({ error: { code: err.code, message: err.message } }, { status: STATUS[err.code] });
  }
  console.error("Unhandled error", err instanceof Error ? err.name : typeof err);
  return json({ error: { code: "INTERNAL", message: "Internal error" } }, { status: STATUS.INTERNAL });
}
