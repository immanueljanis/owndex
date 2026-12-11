import { test } from "node:test";
import assert from "node:assert/strict";
import { AppError, STATUS, json, toResponse } from "./http.ts";

test("json returns a JSON response with the given status", async () => {
  const res = json({ a: 1 }, { status: 201 });
  assert.equal(res.status, 201);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  assert.deepEqual(await res.json(), { a: 1 });
});

test("STATUS maps every error code to its HTTP status", () => {
  assert.deepEqual(STATUS, {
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
  });
});

test("toResponse maps AppError to status and body", async () => {
  const res = toResponse(new AppError("NO_ROUTE", "No route"));
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: { code: "NO_ROUTE", message: "No route" } });
});

test("toResponse hides unknown errors", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const res = toResponse(new Error("secret detail"));
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: { code: "INTERNAL", message: "Internal error" } });
  assert.equal(log.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(log.mock.calls[0].arguments), /secret detail/);
  assert.match(JSON.stringify(log.mock.calls[0].arguments), /Error/);
});
