import { isRecord } from "./parse.ts";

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
  | "FORBIDDEN"
  | "UPSTREAM_ERROR"
  | "OUTCOME_UNKNOWN"
  | "SWAP_PENDING"
  | "BUSY"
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
  FORBIDDEN: 403,
  UPSTREAM_ERROR: 502,
  OUTCOME_UNKNOWN: 409,
  SWAP_PENDING: 409,
  BUSY: 503,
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

/**
 * Builds a JSON response. It sets `Cache-Control: no-store` unless the caller sets a Cache-Control header,
 * so no browser or shared cache keeps an API answer by accident.
 */
export function json(data: unknown, init?: ResponseInit): Response {
  const headers = new Headers(init?.headers);
  if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
  return Response.json(data, { ...init, headers });
}

const MAX_BODY_BYTES = 16384;

/**
 * Reads the body of a request or a response as bytes, chunk by chunk, and stops past `maxBytes` with INVALID_INPUT,
 * so a body over the limit never sits in memory whole. A caller that reads an upstream answer maps that error to its own code.
 */
export async function readBytes(req: Pick<Request, "body">, maxBytes: number): Promise<Buffer> {
  if (req.body === null) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new AppError("INVALID_INPUT", "Body is too large");
    }
    chunks.push(value);
  }
}

/** Reads a body as UTF-8 text under the rules of {@link readBytes}. */
export async function readText(req: Pick<Request, "body">, maxBytes: number): Promise<string> {
  return (await readBytes(req, maxBytes)).toString("utf8");
}

/**
 * Reads a JSON body of at most `maxBytes` (default 16 KB) and returns the parsed value, of any JSON type.
 * A larger body throws INVALID_INPUT "Body is too large"; an empty body or one that is not JSON throws INVALID_INPUT
 * "Body must be JSON".
 */
export async function readJson(req: Request, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const text = await readText(req, maxBytes);
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError("INVALID_INPUT", "Body must be JSON");
  }
}

/**
 * Reads a JSON object body of at most 16 KB and returns only `fields`, which must all be strings.
 * A larger body, a body that is not JSON or not an object, or one without a field as a string throws INVALID_INPUT.
 */
export async function readStringFields<K extends string>(req: Request, fields: readonly K[]): Promise<Record<K, string>> {
  const body = await readJson(req);
  const record: Record<string, unknown> = isRecord(body) ? { ...body } : {};
  if (!fields.every((field) => typeof record[field] === "string")) {
    throw new AppError("INVALID_INPUT", `Body needs the string fields ${fields.join(", ")}`);
  }
  return Object.fromEntries(fields.map((field) => [field, record[field]])) as Record<K, string>;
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
