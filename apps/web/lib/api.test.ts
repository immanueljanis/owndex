import assert from "node:assert/strict";
import { test } from "node:test";
import { STATUS } from "@owndex/core/http.ts";
import { MESSAGES, api, post } from "./api.ts";
import { amount, pct, shortUsd, usd } from "./format.ts";

const reply = (status: number, body: string) => (async () => new Response(body, { status })) as typeof fetch;

test("every server error code has a plain message", () => {
  for (const code of Object.keys(STATUS)) assert.ok(MESSAGES[code as keyof typeof MESSAGES], code);
});

test("a JSON error keeps its code and uses the plain message", async () => {
  const r = await api("/x", undefined, reply(429, JSON.stringify({ error: { code: "SPONSOR_LIMIT", message: "raw" } })));
  assert.deepEqual(r, { ok: false, error: { code: "SPONSOR_LIMIT", message: MESSAGES.SPONSOR_LIMIT, status: 429 } });
});

test("a 502 without JSON becomes UPSTREAM_ERROR", async () => {
  const r = await api("/x", undefined, reply(502, "<html>bad gateway</html>"));
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.error.code, "UPSTREAM_ERROR");
});

test("an unknown code from a 4xx becomes INTERNAL", async () => {
  const r = await api("/x", undefined, reply(400, JSON.stringify({ error: { code: "WHAT" } })));
  assert.equal(!r.ok && r.error.code, "INTERNAL");
});

test("a failed fetch becomes NETWORK", async () => {
  const r = await api("/x", undefined, (async () => { throw new TypeError("offline"); }) as typeof fetch);
  assert.deepEqual(r, { ok: false, error: { code: "NETWORK", message: MESSAGES.NETWORK, status: 0 } });
});

test("a success returns the body and post sends JSON", async () => {
  let sent: RequestInit | undefined;
  const f = (async (_p: string, init?: RequestInit) => { sent = init; return new Response('{"a":1}', { status: 200 }); }) as typeof fetch;
  assert.deepEqual(await post("/x", { b: 2 }, f), { ok: true, data: { a: 1 } });
  assert.equal(sent?.method, "POST");
  assert.equal(sent?.body, '{"b":2}');
});

test("formats follow the language rules", () => {
  assert.equal(usd(96.371), "$96.37");
  assert.equal(usd(null), "–");
  assert.equal(shortUsd(104200), "$104k");
  assert.equal(shortUsd(2_200_000), "$2.2M");
  assert.equal(amount(0.051912), "0.05191");
  assert.equal(pct(1.234), "▲ +1.23%");
  assert.equal(pct(-0.5, 1), "▼ −0.5%");
});

test("the sponsor limit words fit the open-order limit, the wallet day cap and the day cap of all wallets", () => {
  assert.equal(MESSAGES.SPONSOR_LIMIT, "Owndex cannot pay the network fee for more orders right now. Wait a few minutes and try again. If it still fails, try again tomorrow.");
});
