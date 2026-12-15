import { after, beforeEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AppError } from "./http.ts";
import { clearCache } from "./cache.ts";
import { clearRateLimits } from "./rate-limit.ts";
import type { Fetch } from "./cg.ts";
import { USDC_MINT, execute, getOrder, parseUsd, quote } from "./jupiter.ts";

const KOX_MINT = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
const TAKER = "E9LBfA9FkqXnNF86WqN4fQJmDNUEevJruvGUJ1tPDA8E";
const PAYER = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9";
const UPSTREAM_TEXT = "secret upstream text";

function readFixture(name: string): any {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8"));
}

const koxQuote = readFixture("jup-quote-kox.json");
const sbuxxNoRoute = readFixture("jup-quote-sbuxx.json");

const orderBody = {
  transaction: "AQAAAAAAAAAA",
  requestId: "01a26380-74cb-77ae-b236-de21a8453cc5",
  outAmount: "1018489",
  lastValidBlockHeight: "458087107",
  router: "metis",
};

const savedKey = process.env.JUPITER_API_KEY;

beforeEach(() => {
  delete process.env.JUPITER_API_KEY;
  delete process.env.JUPITER_QUOTE_MINUTE_CAP;
  clearCache();
  clearRateLimits();
});

after(() => {
  delete process.env.JUPITER_QUOTE_MINUTE_CAP;
  if (savedKey === undefined) delete process.env.JUPITER_API_KEY;
  else process.env.JUPITER_API_KEY = savedKey;
});

function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const impl: Fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return handler(String(input), init);
  };
  return { impl, calls };
}

function isAppError(code: string, message: RegExp) {
  return (err: unknown) => err instanceof AppError && err.code === code && message.test(err.message);
}

function params(url: string): URLSearchParams {
  return new URL(url).searchParams;
}

const quoteArgs = { inputMint: USDC_MINT, outputMint: KOX_MINT, amount: 1000000n };
const orderArgs = { ...quoteArgs, taker: TAKER, payer: PAYER };

test("USDC_MINT is the mainnet USDC mint", () => {
  assert.equal(USDC_MINT, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
});

test("quote parses amounts as bigint", async () => {
  const { impl, calls } = fakeFetch(() => Response.json(koxQuote));
  const result = await quote(quoteArgs, { fetch: impl });
  assert.deepEqual(result, {
    inAmount: 1000000n,
    outAmount: 1018489n,
    priceImpactPct: koxQuote.priceImpact,
    routeLabels: ["Whirlpool"],
  });
  assert.equal(typeof result?.inAmount, "bigint");
  assert.equal(typeof result?.outAmount, "bigint");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith("https://api.jup.ag/swap/v2/order?"));
});

test("quote asks for the same routes the sponsored order can use and sends no taker", async () => {
  const { impl, calls } = fakeFetch(() => Response.json(koxQuote));
  await quote(quoteArgs, { fetch: impl });
  const sent = params(calls[0].url);
  assert.equal(sent.get("inputMint"), USDC_MINT);
  assert.equal(sent.get("outputMint"), KOX_MINT);
  assert.equal(sent.get("amount"), "1000000");
  assert.equal(sent.get("excludeRouters"), "jupiterz,dflow,okx");
  assert.equal(sent.has("taker"), false);
  assert.equal(sent.has("payer"), false);
});

test("quote sets priceImpactPct to null when the response has no price impact field", async () => {
  const { priceImpact: _dropped, ...withoutImpact } = koxQuote;
  const { impl } = fakeFetch(() => Response.json(withoutImpact));
  const result = await quote(quoteArgs, { fetch: impl });
  assert.equal(result?.priceImpactPct, null);
});

test("quote returns null when there is no route", async () => {
  const { impl } = fakeFetch(() => Response.json(sbuxxNoRoute.body, { status: sbuxxNoRoute.status }));
  assert.equal(await quote({ ...quoteArgs, outputMint: "Xs9gd8SGbYQn9kkUYQayn46BdqQbvvUshEF6ZpRAzM7" }, { fetch: impl }), null);
});

test("quote maps 429 to UPSTREAM_ERROR", async () => {
  const { impl } = fakeFetch(() => new Response(`[API Gateway] ${UPSTREAM_TEXT}`, { status: 429 }));
  await assert.rejects(quote(quoteArgs, { fetch: impl }), (err) => {
    assert.ok(isAppError("UPSTREAM_ERROR", /\(429\)/)(err));
    assert.doesNotMatch((err as Error).message, new RegExp(`${UPSTREAM_TEXT}|api\\.jup\\.ag|${KOX_MINT}`));
    return true;
  });
});

test("quote maps 5xx, a rejected request and a body that is not a quote to UPSTREAM_ERROR", async () => {
  const cases: Fetch[] = [
    async () => Response.json({ error: UPSTREAM_TEXT }, { status: 503 }),
    async () => Response.json({ error: "Invalid outputMint" }, { status: 400 }),
    async () => new Response("<html>gateway</html>", { status: 200 }),
    async () => Response.json({ inAmount: "abc", outAmount: "1" }),
    async () => {
      throw new TypeError("connect ECONNREFUSED 10.0.0.1:443");
    },
  ];
  for (const impl of cases) {
    clearCache();
    await assert.rejects(quote(quoteArgs, { fetch: impl }), (err) => {
      assert.ok(isAppError("UPSTREAM_ERROR", /Jupiter/)(err));
      assert.doesNotMatch((err as Error).message, new RegExp(`${UPSTREAM_TEXT}|ECONNREFUSED|10\\.0\\.0\\.1|api\\.jup\\.ag`));
      return true;
    });
  }
});

test("quote is cached for 20 seconds by its parameters, no-route answers included", async () => {
  const { impl, calls } = fakeFetch(() => Response.json(koxQuote));
  await quote(quoteArgs, { fetch: impl });
  await quote(quoteArgs, { fetch: impl });
  assert.equal(calls.length, 1);
  await quote({ ...quoteArgs, amount: 2000000n }, { fetch: impl });
  assert.equal(calls.length, 2);

  clearCache();
  const none = fakeFetch(() => Response.json(sbuxxNoRoute.body, { status: sbuxxNoRoute.status }));
  assert.equal(await quote(quoteArgs, { fetch: none.impl }), null);
  assert.equal(await quote(quoteArgs, { fetch: none.impl }), null);
  assert.equal(none.calls.length, 1);
});

test("quote does not keep a failed request", async () => {
  let fail = true;
  const { impl, calls } = fakeFetch(() => (fail ? new Response("", { status: 500 }) : Response.json(koxQuote)));
  await assert.rejects(quote(quoteArgs, { fetch: impl }), isAppError("UPSTREAM_ERROR", /\(500\)/));
  fail = false;
  assert.equal((await quote(quoteArgs, { fetch: impl }))?.outAmount, 1018489n);
  assert.equal(calls.length, 2);
});

test("the api key goes in the x-api-key header only when JUPITER_API_KEY is set", async () => {
  const { impl, calls } = fakeFetch(() => Response.json(koxQuote));
  await quote(quoteArgs, { fetch: impl });
  assert.equal((calls[0].init?.headers as Record<string, string>)["x-api-key"], undefined);

  process.env.JUPITER_API_KEY = "test-jup-key";
  clearCache();
  await quote(quoteArgs, { fetch: impl });
  assert.equal((calls[1].init?.headers as Record<string, string>)["x-api-key"], "test-jup-key");
  assert.doesNotMatch(calls[1].url, /test-jup-key/);
});

test("getOrder sends taker, payer and excludeRouters=jupiterz", async () => {
  const { impl, calls } = fakeFetch(() => Response.json(orderBody));
  const order = await getOrder(orderArgs, { fetch: impl });
  assert.deepEqual(order, {
    transaction: "AQAAAAAAAAAA",
    requestId: "01a26380-74cb-77ae-b236-de21a8453cc5",
    outAmount: 1018489n,
    lastValidBlockHeight: 458087107,
    router: "metis",
  });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith("https://api.jup.ag/swap/v2/order?"));
  const sent = params(calls[0].url);
  assert.equal(sent.get("inputMint"), USDC_MINT);
  assert.equal(sent.get("outputMint"), KOX_MINT);
  assert.equal(sent.get("amount"), "1000000");
  assert.equal(sent.get("taker"), TAKER);
  assert.equal(sent.get("payer"), PAYER);
  assert.equal(sent.get("excludeRouters"), "jupiterz");
});

test("getOrder is never cached", async () => {
  const { impl, calls } = fakeFetch(() => Response.json(orderBody));
  await getOrder(orderArgs, { fetch: impl });
  await getOrder(orderArgs, { fetch: impl });
  assert.equal(calls.length, 2);
});

test("getOrder throws NO_ROUTE for an empty transaction", async () => {
  const bodies = [
    { ...orderBody, transaction: "" },
    { ...orderBody, transaction: null },
    { ...orderBody, transaction: "", errorCode: 2, error: "Something else", errorMessage: "Something else" },
  ];
  for (const body of bodies) {
    const { impl } = fakeFetch(() => Response.json(body));
    await assert.rejects(getOrder(orderArgs, { fetch: impl }), isAppError("NO_ROUTE", /no transaction/));
  }
});

test("getOrder throws INSUFFICIENT_FUNDS for an empty transaction with errorCode 1 or an insufficient funds message", async () => {
  const bodies = [
    { ...orderBody, transaction: "", errorCode: 1, error: "Insufficient funds", errorMessage: "Insufficient funds" },
    { ...orderBody, transaction: null, errorCode: 1 },
    { ...orderBody, transaction: "", error: "Insufficient funds" },
    { ...orderBody, transaction: "", errorMessage: "insufficient funds for the swap" },
  ];
  for (const body of bodies) {
    const { impl } = fakeFetch(() => Response.json(body));
    await assert.rejects(getOrder(orderArgs, { fetch: impl }), (err) => {
      assert.ok(isAppError("INSUFFICIENT_FUNDS", /^Not enough balance for this swap$/)(err));
      return true;
    });
  }
});

test("getOrder throws NO_ROUTE when Jupiter finds no quotes", async () => {
  const { impl } = fakeFetch(() => Response.json(sbuxxNoRoute.body, { status: sbuxxNoRoute.status }));
  await assert.rejects(getOrder(orderArgs, { fetch: impl }), isAppError("NO_ROUTE", /no route/i));
});

test("getOrder rejects a router other than metis", async () => {
  const { impl } = fakeFetch(() => Response.json({ ...orderBody, router: "jupiterz" }));
  await assert.rejects(getOrder(orderArgs, { fetch: impl }), (err) => {
    assert.ok(isAppError("UPSTREAM_ERROR", /router/)(err));
    assert.doesNotMatch((err as Error).message, /jupiterz/);
    return true;
  });
});

test("getOrder rejects an order without a usable request id, amount or block height", async () => {
  const broken = [
    { ...orderBody, requestId: "" },
    { ...orderBody, outAmount: "1.5" },
    { ...orderBody, lastValidBlockHeight: undefined },
    { ...orderBody, lastValidBlockHeight: "soon" },
  ];
  for (const body of broken) {
    const { impl } = fakeFetch(() => Response.json(body));
    await assert.rejects(getOrder(orderArgs, { fetch: impl }), isAppError("UPSTREAM_ERROR", /Jupiter/));
  }
});

test("getOrder maps 429 to UPSTREAM_ERROR without the upstream text", async () => {
  const { impl } = fakeFetch(() => new Response(`[API Gateway] ${UPSTREAM_TEXT}`, { status: 429 }));
  await assert.rejects(getOrder(orderArgs, { fetch: impl }), (err) => {
    assert.ok(isAppError("UPSTREAM_ERROR", /\(429\)/)(err));
    assert.doesNotMatch((err as Error).message, new RegExp(`${UPSTREAM_TEXT}|${TAKER}|${PAYER}`));
    return true;
  });
});

test("execute posts signedTransaction and requestId as JSON", async () => {
  const { impl, calls } = fakeFetch(() =>
    Response.json({ status: "Success", signature: "5Sig", slot: "1", code: 0, totalInputAmount: "1000000" }),
  );
  process.env.JUPITER_API_KEY = "test-jup-key";
  const result = await execute({ signedTransaction: "AQID", requestId: "req-1" }, { fetch: impl });
  assert.deepEqual(result, { status: "Success", signature: "5Sig", code: 0, error: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.jup.ag/swap/v2/execute");
  assert.equal(calls[0].init?.method, "POST");
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers["x-api-key"], "test-jup-key");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { signedTransaction: "AQID", requestId: "req-1" });
});

test("execute returns a failed result with its code instead of throwing", async () => {
  const failed = fakeFetch(() => Response.json({ status: "Failed", code: -1003, error: "Transaction not fully signed" }));
  assert.deepEqual(await execute({ signedTransaction: "AQID", requestId: "req-1" }, { fetch: failed.impl }), {
    status: "Failed",
    signature: null,
    code: -1003,
    error: "Transaction not fully signed",
  });

  const rejected = fakeFetch(() => Response.json({ code: -2, error: "Failed to decode signed transaction" }, { status: 400 }));
  assert.deepEqual(await execute({ signedTransaction: "AA==", requestId: "req-1" }, { fetch: rejected.impl }), {
    status: "Failed",
    signature: null,
    code: -2,
    error: "Failed to decode signed transaction",
  });
});

test("execute maps 429, 5xx, a body without a result code and a positive code to UPSTREAM_ERROR", async () => {
  const cases = [
    () => new Response(`[API Gateway] ${UPSTREAM_TEXT}`, { status: 429 }),
    () => Response.json({ status: "Failed", code: -1, error: UPSTREAM_TEXT }, { status: 502 }),
    () => Response.json({ hello: "world" }),
    () => new Response("not json", { status: 200 }),
    () => Response.json({ code: 401, error: UPSTREAM_TEXT }, { status: 401 }),
    () => Response.json({ status: "Failed", code: 403, error: UPSTREAM_TEXT }, { status: 403 }),
    () => Response.json({ code: "-2", error: UPSTREAM_TEXT }, { status: 400 }),
    () => Response.json({ code: -1.5, error: UPSTREAM_TEXT }, { status: 400 }),
  ];
  for (const handler of cases) {
    const { impl } = fakeFetch(handler);
    await assert.rejects(execute({ signedTransaction: "AQID", requestId: "req-1" }, { fetch: impl }), (err) => {
      assert.ok(isAppError("UPSTREAM_ERROR", /Jupiter/)(err));
      assert.doesNotMatch((err as Error).message, new RegExp(UPSTREAM_TEXT));
      return true;
    });
  }
});

test("parseUsd turns a USD text of 1 to 10000 with at most 6 decimals into raw USDC", () => {
  assert.equal(parseUsd("1"), 1000000n);
  assert.equal(parseUsd("5.25"), 5250000n);
  assert.equal(parseUsd("1.000001"), 1000001n);
  assert.equal(parseUsd("12.34"), 12340000n);
  assert.equal(parseUsd("10000"), 10000000000n);
});

test("parseUsd rejects text that is not a plain USD decimal with INVALID_INPUT", () => {
  const bad = ["5.1234567", "05", "1e3", "1e1", " 5", "5 ", "-5", "5.", ".5", "0x10", "10000.000001", "10001", "Infinity", "NaN", "", "5,5", "five"];
  for (const text of bad) assert.throws(() => parseUsd(text), { code: "INVALID_INPUT" }, JSON.stringify(text));
});

test("parseUsd rejects an amount under 1 USD with AMOUNT_TOO_SMALL", () => {
  for (const text of ["0", "0.99", "0.5", "0.000001"]) assert.throws(() => parseUsd(text), { code: "AMOUNT_TOO_SMALL" }, text);
});

const NO_QUOTE_LOG = `jupiter: no quote for a payer order, mint ${KOX_MINT}; check fee wallet SOL balance`;

test("getOrder logs one fixed line when a payer order finds no quotes, without any upstream text", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const body = { ...sbuxxNoRoute.body, error: "Failed to get quotes", errorMessage: UPSTREAM_TEXT };
  const { impl } = fakeFetch(() => Response.json(body, { status: sbuxxNoRoute.status }));
  await assert.rejects(getOrder(orderArgs, { fetch: impl }), isAppError("NO_ROUTE", /no route/i));
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [[NO_QUOTE_LOG]]);
});

test("getOrder names the stock mint in the no quote line for a sell as well as for a buy", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { impl } = fakeFetch(() => Response.json(sbuxxNoRoute.body, { status: sbuxxNoRoute.status }));
  await assert.rejects(getOrder({ ...orderArgs, inputMint: KOX_MINT, outputMint: USDC_MINT }, { fetch: impl }), isAppError("NO_ROUTE", /no route/i));
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [[NO_QUOTE_LOG]]);
});

const NO_KEY_WARNING = "jupiter: JUPITER_API_KEY is not set, so Jupiter allows about 30 calls a minute for the whole server";

function setNodeEnv(t: TestContext, value: string): void {
  const saved = process.env.NODE_ENV;
  t.after(() => {
    if (saved === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Object.assign(process.env, { NODE_ENV: saved });
  });
  Object.assign(process.env, { NODE_ENV: value });
}

/**
 * A Jupiter execute answer, for the calls that spend no budget and so need no database in production.
 */
const EXECUTED = { status: "Success", signature: "5Sig", slot: "1", code: 0, totalInputAmount: "1000000" };

test("Jupiter calls log no key warning outside production, or when a key is set", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { impl } = fakeFetch(() => Response.json(koxQuote));
  setNodeEnv(t, "development");
  await quote(quoteArgs, { fetch: impl });
  Object.assign(process.env, { NODE_ENV: "production" });
  process.env.JUPITER_API_KEY = "test-jupiter-key";
  await getOrder(orderArgs, { fetch: fakeFetch(() => Response.json(orderBody)).impl });
  await execute({ signedTransaction: "AQID", requestId: "req-1" }, { fetch: fakeFetch(() => Response.json(EXECUTED)).impl });
  assert.equal(warn.mock.callCount(), 0);
});

test("the first Jupiter call in production without a key logs one warning for the whole process", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { impl } = fakeFetch(() => Response.json(orderBody));
  setNodeEnv(t, "production");
  await getOrder(orderArgs, { fetch: impl });
  await getOrder(orderArgs, { fetch: impl });
  await execute({ signedTransaction: "AQID", requestId: "req-1" }, { fetch: fakeFetch(() => Response.json(EXECUTED)).impl });
  assert.deepEqual(warn.mock.calls.map((c) => c.arguments), [[NO_KEY_WARNING]]);
});

test("a quote without a payer that finds no route, and an empty order transaction, log nothing", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const noRoute = fakeFetch(() => Response.json(sbuxxNoRoute.body, { status: sbuxxNoRoute.status }));
  assert.equal(await quote({ inputMint: USDC_MINT, outputMint: KOX_MINT, amount: 1000000n }, { fetch: noRoute.impl }), null);
  const empty = fakeFetch(() => Response.json({ ...orderBody, transaction: "" }));
  await assert.rejects(getOrder(orderArgs, { fetch: empty.impl }), isAppError("NO_ROUTE", /no transaction/));
  assert.equal(log.mock.calls.length, 0);
});

const MIDDLE_OF_A_MINUTE = Date.UTC(2026, 11, 11, 12, 0, 30);

function freezeTime(t: TestContext): void {
  t.mock.timers.enable({ apis: ["Date"], now: MIDDLE_OF_A_MINUTE });
}

test("quote allows 40 upstream calls a minute by default, then throws BUSY and sends nothing", async (t) => {
  freezeTime(t);
  const { impl, calls } = fakeFetch(() => Response.json(koxQuote));
  for (let i = 0; i < 40; i++) await quote({ ...quoteArgs, amount: BigInt(1000000 + i) }, { fetch: impl });
  await assert.rejects(quote({ ...quoteArgs, amount: 5000000n }, { fetch: impl }), isAppError("BUSY", /busy/i));
  assert.equal(calls.length, 40);
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 30000);
  assert.equal((await quote({ ...quoteArgs, amount: 5000000n }, { fetch: impl }))?.outAmount, 1018489n);
  assert.equal(calls.length, 41);
});

test("quote reads the cap from JUPITER_QUOTE_MINUTE_CAP and spends no unit on a cached answer", async (t) => {
  freezeTime(t);
  process.env.JUPITER_QUOTE_MINUTE_CAP = "2";
  const { impl, calls } = fakeFetch(() => Response.json(koxQuote));
  for (let i = 0; i < 5; i++) await quote(quoteArgs, { fetch: impl });
  await quote({ ...quoteArgs, amount: 2000000n }, { fetch: impl });
  assert.equal(calls.length, 2);
  await assert.rejects(quote({ ...quoteArgs, amount: 3000000n }, { fetch: impl }), isAppError("BUSY", /busy/i));
  assert.equal((await quote(quoteArgs, { fetch: impl }))?.outAmount, 1018489n);
  assert.equal(calls.length, 2);
});

test("a quote that the budget refuses is not cached", async (t) => {
  freezeTime(t);
  process.env.JUPITER_QUOTE_MINUTE_CAP = "1";
  const { impl, calls } = fakeFetch(() => Response.json(koxQuote));
  await quote(quoteArgs, { fetch: impl });
  const other = { ...quoteArgs, amount: 2000000n };
  await assert.rejects(quote(other, { fetch: impl }), isAppError("BUSY", /busy/i));
  await assert.rejects(quote(other, { fetch: impl }), isAppError("BUSY", /busy/i));
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 30000);
  assert.equal((await quote(other, { fetch: impl }))?.outAmount, 1018489n);
  assert.equal(calls.length, 2);
});

test("the quote budget never limits getOrder or execute", async (t) => {
  freezeTime(t);
  process.env.JUPITER_QUOTE_MINUTE_CAP = "1";
  const quoted = fakeFetch(() => Response.json(koxQuote));
  await quote(quoteArgs, { fetch: quoted.impl });
  await assert.rejects(quote({ ...quoteArgs, amount: 2000000n }, { fetch: quoted.impl }), isAppError("BUSY", /busy/i));
  const orders = fakeFetch(() => Response.json(orderBody));
  for (let i = 0; i < 60; i++) await getOrder(orderArgs, { fetch: orders.impl });
  assert.equal(orders.calls.length, 60);
  const executes = fakeFetch(() => Response.json({ status: "Success", signature: "sig", code: 0 }));
  for (let i = 0; i < 60; i++) await execute({ signedTransaction: "AQ", requestId: "r" }, { fetch: executes.impl });
  assert.equal(executes.calls.length, 60);
});
