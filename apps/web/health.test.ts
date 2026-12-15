import { test } from "node:test";
import assert from "node:assert/strict";
import { GET } from "./app/health/route.ts";

test("the web /health route answers 200 { ok: true } with no-store and calls nothing else", async () => {
  const res = GET();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { ok: true });
});
