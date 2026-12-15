import { test } from "node:test";
import assert from "node:assert/strict";
import { AppError, STATUS, json, readJson, readStringFields, toResponse } from "./http.ts";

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
    OUTCOME_UNKNOWN: 409,
    SWAP_PENDING: 409,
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

function post(body: BodyInit | null): Request {
  return new Request("http://localhost/api/x", { method: "POST", body });
}

test("readStringFields returns only the named string fields of a JSON object", async () => {
  const req = post(JSON.stringify({ requestId: "r1", signedTransaction: "AAAA", extra: 1 }));
  assert.deepEqual(await readStringFields(req, ["requestId", "signedTransaction"]), { requestId: "r1", signedTransaction: "AAAA" });
});

test("readStringFields rejects a body that is not a JSON object with the string fields", async () => {
  const bodies = [null, "", "not json", "[]", "null", "5", '"text"', '{"requestId":"r1"}', '{"requestId":"r1","signedTransaction":5}'];
  for (const body of bodies) {
    await assert.rejects(readStringFields(post(body), ["requestId", "signedTransaction"]), { code: "INVALID_INPUT" }, String(body));
  }
});

test("readStringFields rejects a body over 16 KB", async () => {
  const fits = JSON.stringify({ a: "x".repeat(16384 - 8) });
  assert.equal(Buffer.byteLength(fits), 16384);
  assert.deepEqual(await readStringFields(post(fits), ["a"]), { a: "x".repeat(16376) });
  await assert.rejects(readStringFields(post(JSON.stringify({ a: "x".repeat(16384) })), ["a"]), { code: "INVALID_INPUT", message: "Body is too large" });
});

test("readJson returns any JSON value up to the given size", async () => {
  const fits = JSON.stringify({ image: { base64: "x".repeat(20000 - 23) } });
  assert.equal(Buffer.byteLength(fits), 20000);
  assert.deepEqual(await readJson(post(fits), 20000), JSON.parse(fits));
  assert.deepEqual(await readJson(post("[1,null]"), 20000), [1, null]);
  await assert.rejects(readJson(post(fits), 19999), { code: "INVALID_INPUT", message: "Body is too large" });
  await assert.rejects(readJson(post(fits)), { code: "INVALID_INPUT", message: "Body is too large" });
  await assert.rejects(readJson(post("not json"), 20000), { code: "INVALID_INPUT", message: "Body must be JSON" });
  await assert.rejects(readJson(post(null), 20000), { code: "INVALID_INPUT", message: "Body must be JSON" });
});
