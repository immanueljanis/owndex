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
    FORBIDDEN: 403,
    UPSTREAM_ERROR: 502,
    BUSY: 503,
    CONFIG_MISSING: 500,
    INTERNAL: 500,
  });
});

test("json sets no-store", () => {
  assert.equal(json({ a: 1 }).headers.get("cache-control"), "no-store");
  assert.equal(json({ a: 1 }, { status: 201, headers: { "x-test": "1" } }).headers.get("cache-control"), "no-store");
});

test("json keeps a Cache-Control header that the caller sets", () => {
  const res = json({ a: 1 }, { headers: { "Cache-Control": "public, max-age=60" } });
  assert.equal(res.headers.get("cache-control"), "public, max-age=60");
});

test("toResponse sets no-store on an error body", () => {
  assert.equal(toResponse(new AppError("BUSY")).headers.get("cache-control"), "no-store");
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
