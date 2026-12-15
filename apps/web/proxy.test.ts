import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { NextRequest } from "next/server.js";
import { proxy } from "./proxy.ts";

const saved = process.env.API_ORIGIN;

afterEach(() => {
  if (saved === undefined) delete process.env.API_ORIGIN;
  else process.env.API_ORIGIN = saved;
});

test("proxy sends an /api call to API_ORIGIN with its path and query", () => {
  process.env.API_ORIGIN = "http://owndex_api:3000";
  const res = proxy(new NextRequest("https://owndex.app/api/best/coca-cola?usd=5"));
  assert.equal(res.headers.get("x-middleware-rewrite"), "http://owndex_api:3000/api/best/coca-cola?usd=5");
});

test("proxy answers 500 CONFIG_MISSING in the error body when API_ORIGIN is unset", async () => {
  delete process.env.API_ORIGIN;
  const res = proxy(new NextRequest("https://owndex.app/api/best/coca-cola?usd=5"));
  assert.equal(res.status, 500);
  assert.equal(res.headers.get("x-middleware-rewrite"), null);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { error: { code: "CONFIG_MISSING", message: "Missing environment variable API_ORIGIN" } });
});

test("the rewrite proxy of Next sets no xfwd option, so it does not add its own address to x-forwarded-for", () => {
  const file = createRequire(import.meta.url).resolve("next/dist/server/lib/router-utils/proxy-request.js");
  assert.doesNotMatch(readFileSync(file, "utf8"), /xfwd/);
});
