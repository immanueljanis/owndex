import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchLive } from "../../apps/web/app/(site)/live.ts";

test("fetchLive calls /api/landing once at the base and sends the visitor's x-forwarded-for", async () => {
  const calls: { url: string; forwarded: string | null }[] = [];
  const doFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({ url: String(input), forwarded: new Headers(init?.headers).get("x-forwarded-for") });
    return Response.json({ cards: { ko: { id: "coca-cola", price: 93 } } });
  }) as typeof fetch;
  const live = await fetchLive("http://owndex_api:3000", "198.51.100.7", doFetch);
  assert.deepEqual(calls, [{ url: "http://owndex_api:3000/api/landing", forwarded: "198.51.100.7" }]);
  assert.equal(live.ko?.price, 93);
  assert.equal(live.meta, null);
});

test("fetchLive gives a page with no numbers when the API fails or the base is not a URL", async () => {
  const empty = { ko: null, aapl: null, mcd: null, nflx: null, sbux: null, meta: null, spot: null, nke: null, tsla: null, googl: null, nvda: null };
  const failing = (async () => new Response("Internal Server Error", { status: 500 })) as unknown as typeof fetch;
  assert.deepEqual(await fetchLive("http://owndex_api:3000", null, failing), empty);
  assert.deepEqual(await fetchLive("owndex_api:3000", null, failing), empty);
});
