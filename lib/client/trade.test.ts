import assert from "node:assert/strict";
import { test } from "node:test";
import { STATUS } from "../http.ts";
import { MESSAGES, post } from "./api.ts";
import {
  EXECUTE_TIMEOUT_MS,
  MAX_TRIES,
  NOT_SENT,
  NOT_SIGNED,
  ORDER_TIMEOUT_MS,
  PENDING_KEY,
  RETRY_MS,
  SIGNED_OUT,
  UNFINISHED,
  WALLET_CHANGED,
  buyPlan,
  createTrader,
  readPending,
  sellAmount,
  sellPlan,
  type PendingSwap,
  type Store,
  type TradeInput,
  type TradeStep,
} from "./trade.ts";

const WALLET = "7xKqWALLETaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaF3m9";
const OTHER = "9yLpOTHERbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbQ2w1";
const MINT = "XsaHND8sHyfMfsWPj6kSdd5VwvCayZvjYgKmmcNL5qh";
const UNSIGNED = Uint8Array.from([1, 2, 3, 250, 0]);
const SIGNED = Uint8Array.from([9, 1, 2, 3, 250, 0]);
const UNSIGNED_B64 = Buffer.from(UNSIGNED).toString("base64");
const SIGNED_B64 = Buffer.from(SIGNED).toString("base64");
const ORDER = { requestId: "req-1", transaction: UNSIGNED_B64, outAmount: "51912", lastValidBlockHeight: 100, signature: "sigFee1" };
const BUY: TradeInput = { side: "buy", brand: "Coca-Cola", symbol: "KO", mint: MINT, amount: "5" };
const LANDED = { status: "Success", signature: "sigFee1", code: 0, error: null, requestId: "req-1" };

type Answer = (init: RequestInit) => Response | Promise<Response>;
type Wallet = { address: string | null; signTransaction(tx: Uint8Array): Promise<Uint8Array> };
const json = (status: number, body: unknown): Answer => () => new Response(JSON.stringify(body), { status });
const text = (status: number, body: string): Answer => () => new Response(body, { status });
const offline: Answer = () => {
  throw new TypeError("offline");
};
/** An answer that never comes: it waits until the request is aborted, as a real fetch does. `onCall` runs when the request starts. */
const hang =
  (onCall: () => void = () => {}): Answer =>
  (init) =>
    new Promise((_, reject) => {
      onCall();
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
const fail = (code: string, status: number): Answer => json(status, { error: { code, message: "server words" } });

function memoryStore(): Store & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

/**
 * A fake API and a fake wallet. `answers` lists the replies of each route in order; the last one repeats.
 * `onOrder` runs when the order reply is read, and `onSign` when the wallet signs, to change the wallet in between.
 * `keptAtExecute` holds the kept requestId at the time of each execute call. `timeouts` holds the wait of each request, and
 * `timers` the controller of each such wait, to make it expire. A request whose signal is already aborted fails as a real fetch does.
 */
function harness(answers: { order?: Answer[]; execute?: Answer[] }, opts: { onOrder?(w: Wallet): void; onSign?(w: Wallet): Promise<Uint8Array> } = {}) {
  const calls: Array<{ path: string; body: Record<string, string> }> = [];
  const steps: TradeStep[] = [];
  const sleeps: number[] = [];
  const signed: Uint8Array[] = [];
  const keptAtExecute: Array<string | undefined> = [];
  const timeouts: number[] = [];
  const timers: AbortController[] = [];
  const store = memoryStore();
  const wallet: Wallet = {
    address: WALLET,
    signTransaction: async (tx: Uint8Array) => {
      signed.push(tx);
      return opts.onSign ? opts.onSign(wallet) : SIGNED;
    },
  };
  const counts = { order: 0, execute: 0 };
  const fetcher = (async (path: string, init?: RequestInit) => {
    const route = path === "/api/swap/order" ? "order" : "execute";
    calls.push({ path, body: JSON.parse(String(init?.body)) });
    if (route === "execute") keptAtExecute.push(readPending(store)?.requestId);
    const list = answers[route] ?? [];
    const answer = list[Math.min(counts[route]++, list.length - 1)];
    if (route === "order") opts.onOrder?.(wallet);
    if (init?.signal?.aborted) throw init.signal.reason;
    return answer(init ?? {});
  }) as typeof fetch;
  const deps = {
    post: <T>(path: string, body: unknown, signal: AbortSignal) => post<T>(path, body, fetcher, signal),
    wallet: () => wallet,
    store,
    timeout: (ms: number) => {
      const timer = new AbortController();
      timeouts.push(ms);
      timers.push(timer);
      return timer.signal;
    },
    sleep: async (ms: number) => void sleeps.push(ms),
    onStep: (step: TradeStep) => void steps.push(step),
  };
  const of = (path: string) => calls.filter((c) => c.path === path);
  return { deps, calls, steps, sleeps, signed, keptAtExecute, timeouts, timers, store, wallet, orders: () => of("/api/swap/order"), executes: () => of("/api/swap/execute") };
}

const keptSwap: PendingSwap = { side: "buy", brand: "Coca-Cola", symbol: "KO", requestId: "req-kept", signedTransaction: SIGNED_B64, wallet: WALLET };

test("a buy orders, signs the order bytes, executes the signed bytes and ends with the signature", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, LANDED)] });
  assert.equal(await createTrader(h.deps).start(BUY), true);
  assert.deepEqual(h.orders().map((c) => c.body), [{ wallet: WALLET, side: "buy", mint: MINT, amount: "5" }]);
  assert.deepEqual(h.signed, [UNSIGNED]);
  assert.deepEqual(h.executes().map((c) => c.body), [{ requestId: "req-1", signedTransaction: SIGNED_B64 }]);
  assert.deepEqual(h.steps, [
    { kind: "ordering" },
    { kind: "signing" },
    { kind: "sending", tries: 1, swap: { side: "buy", brand: "Coca-Cola", symbol: "KO" } },
    { kind: "done", ok: true, signature: "sigFee1", swap: { side: "buy", brand: "Coca-Cola", symbol: "KO" } },
  ]);
  assert.equal(h.store.map.size, 0);
});

test("a landed swap that failed on chain ends as done, not ok, and drops the kept swap", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, { ...LANDED, status: "Failed", code: null, error: "The swap failed" })] });
  await createTrader(h.deps).start(BUY);
  assert.deepEqual(h.steps.at(-1), { kind: "done", ok: false, signature: "sigFee1", swap: { side: "buy", brand: "Coca-Cola", symbol: "KO" } });
  assert.equal(h.store.map.size, 0);
});

test("a reload resumes execute with the kept requestId and sends no order", async () => {
  const h = harness({ execute: [json(200, { ...LANDED, requestId: "req-kept" })] });
  h.store.setItem(PENDING_KEY, JSON.stringify(keptSwap));
  assert.equal(await createTrader(h.deps).resume(), true);
  assert.equal(h.orders().length, 0);
  assert.deepEqual(h.executes().map((c) => c.body), [{ requestId: "req-kept", signedTransaction: SIGNED_B64 }]);
  assert.equal(h.store.map.size, 0);
});

test("a new buy while a swap is kept settles the kept swap and never orders", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, { ...LANDED, requestId: "req-kept" })] });
  h.store.setItem(PENDING_KEY, JSON.stringify(keptSwap));
  await createTrader(h.deps).start(BUY);
  assert.equal(h.orders().length, 0);
  assert.deepEqual(h.executes().map((c) => c.body.requestId), ["req-kept"]);
});

test("resume with nothing kept sends nothing", async () => {
  const h = harness({});
  await createTrader(h.deps).resume();
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.steps, []);
});

test("the swap is kept before execute; OUTCOME_UNKNOWN and a plain-text 500 retry execute with the same requestId, never order", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [fail("OUTCOME_UNKNOWN", 409), text(500, "Internal Server Error"), fail("UPSTREAM_ERROR", 502), json(200, LANDED)] });
  await createTrader(h.deps).start(BUY);
  assert.equal(h.orders().length, 1);
  assert.deepEqual(
    h.executes().map((c) => c.body),
    Array.from({ length: 4 }, () => ({ requestId: "req-1", signedTransaction: SIGNED_B64 })),
  );
  assert.deepEqual(h.sleeps, [RETRY_MS, RETRY_MS, RETRY_MS]);
  assert.deepEqual(h.keptAtExecute, ["req-1", "req-1", "req-1", "req-1"]);
  assert.equal(h.steps.at(-1)?.kind, "done");
  assert.equal(h.store.map.size, 0);
});

test("a failed network call on execute retries the same requestId", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [offline, json(200, LANDED)] });
  await createTrader(h.deps).start(BUY);
  assert.deepEqual(h.executes().map((c) => c.body.requestId), ["req-1", "req-1"]);
  assert.equal(h.steps.at(-1)?.kind, "done");
});

test("an outcome still unknown after every try ends in unknown and keeps the swap for a later resume", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [fail("OUTCOME_UNKNOWN", 409)] });
  await createTrader(h.deps).start(BUY);
  assert.equal(h.executes().length, MAX_TRIES);
  assert.equal(h.orders().length, 1);
  assert.deepEqual(h.steps.at(-1), { kind: "unknown", swap: { side: "buy", brand: "Coca-Cola", symbol: "KO" } });
  assert.equal(readPending(h.store)?.requestId, "req-1");
});

test("a double tap sends one order", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, LANDED)] });
  const trader = createTrader(h.deps);
  const first = trader.start(BUY);
  const second = trader.start(BUY);
  assert.deepEqual(await Promise.all([first, second]), [true, false]);
  assert.equal(h.orders().length, 1);
  assert.equal(h.executes().length, 1);
  assert.equal(await trader.resume(), true);
});

test("a wallet change between order and sign stops the flow before the wallet is asked", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, LANDED)] }, { onOrder: (w) => void (w.address = OTHER) });
  await createTrader(h.deps).start(BUY);
  assert.deepEqual(h.steps.at(-1), { kind: "error", message: WALLET_CHANGED });
  assert.equal(h.signed.length, 0);
  assert.equal(h.executes().length, 0);
  assert.equal(h.store.map.size, 0);
});

test("a wallet change while the wallet signs keeps nothing and sends nothing", async () => {
  const h = harness(
    { order: [json(200, ORDER)], execute: [json(200, LANDED)] },
    {
      onSign: async (w) => {
        w.address = OTHER;
        return SIGNED;
      },
    },
  );
  await createTrader(h.deps).start(BUY);
  assert.deepEqual(h.steps.at(-1), { kind: "error", message: WALLET_CHANGED });
  assert.equal(h.executes().length, 0);
  assert.equal(h.store.map.size, 0);
});

test("a signed-out wallet orders nothing", async () => {
  const h = harness({ order: [json(200, ORDER)] });
  h.wallet.address = null;
  await createTrader(h.deps).start(BUY);
  assert.deepEqual(h.steps, [{ kind: "error", message: SIGNED_OUT }]);
  assert.equal(h.calls.length, 0);
});

test("a refused signature leaves no kept requestId and sends nothing", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, LANDED)] }, { onSign: () => Promise.reject(new Error("User rejected the request")) });
  await createTrader(h.deps).start(BUY);
  assert.deepEqual(h.steps.at(-1), { kind: "error", message: NOT_SIGNED });
  assert.equal(NOT_SIGNED, "Your wallet did not sign. No money moved.");
  assert.equal(h.store.map.size, 0);
  assert.equal(h.executes().length, 0);
});

test("SWAP_PENDING and each cap error on order show their plain message and keep nothing", async () => {
  const cases: Array<[string, number]> = [
    ["SWAP_PENDING", 409],
    ["SPONSOR_LIMIT", 429],
    ["RATE_LIMITED", 429],
    ["BUSY", 503],
  ];
  for (const [code, status] of cases) {
    const h = harness({ order: [fail(code, status)] });
    await createTrader(h.deps).start(BUY);
    assert.deepEqual(h.steps.at(-1), { kind: "error", message: MESSAGES[code as keyof typeof MESSAGES] }, code);
    assert.notEqual(MESSAGES[code as keyof typeof MESSAGES], "server words");
    assert.equal(h.signed.length, 0, code);
    assert.equal(h.store.map.size, 0, code);
  }
});

/** What the execute loop does with each code: drop the kept swap and stop, keep it and stop, or ask again. */
const FINAL_CODES = ["ORDER_EXPIRED", "ORDER_NOT_FOUND", "TX_MISMATCH", "INVALID_INPUT", "SWAP_PENDING"];
const STOP_CODES = ["FORBIDDEN", "CONFIG_MISSING"];

test("every error code of execute is final, stops the loop or is retried, as pinned here", async () => {
  const codes = [...Object.keys(STATUS), "NETWORK"];
  for (const code of codes) {
    const first = code === "NETWORK" ? offline : fail(code, STATUS[code as keyof typeof STATUS]);
    const h = harness({ execute: [first, json(200, { ...LANDED, requestId: "req-kept" })] });
    h.store.setItem(PENDING_KEY, JSON.stringify(keptSwap));
    await createTrader(h.deps).resume();
    const seen = h.executes().length === 2 ? "retry" : readPending(h.store) ? "stop" : "final";
    const pinned = FINAL_CODES.includes(code) ? "final" : STOP_CODES.includes(code) ? "stop" : "retry";
    assert.equal(seen, pinned, code);
    if (pinned === "stop") assert.deepEqual(h.steps.at(-1), { kind: "unknown", swap: { side: "buy", brand: "Coca-Cola", symbol: "KO" } }, code);
  }
});

test("each final execute code shows its words, and only ORDER_EXPIRED and SWAP_PENDING say that no money moved", async () => {
  const words: Record<string, string> = {
    ORDER_EXPIRED: "The order expired before it was sent. No money moved.",
    SWAP_PENDING: "Another order from your wallet is still running, so we did not send this one. No money moved.",
    ORDER_NOT_FOUND: "We could not finish this order. Check your wallet before you buy or sell again.",
    TX_MISMATCH: "We could not finish this order. Check your wallet before you buy or sell again.",
    INVALID_INPUT: "We could not finish this order. Check your wallet before you buy or sell again.",
  };
  assert.deepEqual(Object.keys(words).sort(), [...FINAL_CODES].sort());
  for (const code of FINAL_CODES) {
    const h = harness({ order: [json(200, ORDER)], execute: [fail(code, STATUS[code as keyof typeof STATUS])] });
    await createTrader(h.deps).start(BUY);
    assert.equal(h.executes().length, 1, code);
    assert.deepEqual(h.steps.at(-1), { kind: "ended", message: words[code], swap: { side: "buy", brand: "Coca-Cola", symbol: "KO" } }, code);
    assert.equal(h.store.map.size, 0, code);
  }
  assert.equal(MESSAGES.ORDER_EXPIRED, words.ORDER_EXPIRED);
  assert.equal(NOT_SENT, words.SWAP_PENDING);
  assert.ok(!UNFINISHED.includes("No money moved"));
});

test("each order waits at most 20 s and each execute 50 s, and a timed-out execute is retried with the same requestId", async () => {
  let h!: ReturnType<typeof harness>;
  const expire: Answer = (init) => {
    h.timers.at(-1)?.abort(new DOMException("The operation timed out.", "TimeoutError"));
    if (init.signal?.aborted) throw init.signal.reason;
    return json(200, LANDED)(init);
  };
  h = harness({ order: [json(200, ORDER)], execute: [expire, json(200, LANDED)] });
  await createTrader(h.deps).start(BUY);
  assert.equal(ORDER_TIMEOUT_MS, 20000);
  assert.equal(EXECUTE_TIMEOUT_MS, 50000);
  assert.deepEqual(h.timeouts, [ORDER_TIMEOUT_MS, EXECUTE_TIMEOUT_MS, EXECUTE_TIMEOUT_MS]);
  assert.deepEqual(h.executes().map((c) => c.body.requestId), ["req-1", "req-1"]);
  assert.equal(h.orders().length, 1);
  assert.equal(h.steps.at(-1)?.kind, "done");
});

test("stop aborts the running execute, says nothing more, keeps the swap and lets the next run start", async () => {
  let called!: () => void;
  const calling = new Promise<void>((resolve) => (called = resolve));
  const h = harness({ order: [json(200, ORDER)], execute: [hang(() => called()), json(200, LANDED)] });
  const trader = createTrader(h.deps);
  const run = trader.start(BUY);
  await calling;
  const seen = h.steps.length;
  trader.stop();
  assert.equal(await run, true);
  assert.equal(h.steps.length, seen);
  assert.equal(h.executes().length, 1);
  assert.equal(h.sleeps.length, 0);
  assert.equal(readPending(h.store)?.requestId, "req-1");
  assert.equal(await trader.resume(), true);
  assert.deepEqual(h.executes().map((c) => c.body.requestId), ["req-1", "req-1"]);
  assert.equal(h.steps.at(-1)?.kind, "done");
});

test("a stop while the wallet signs keeps nothing and sends nothing", async () => {
  let trader!: ReturnType<typeof createTrader>;
  const h = harness(
    { order: [json(200, ORDER)], execute: [json(200, LANDED)] },
    {
      onSign: async () => {
        trader.stop();
        return SIGNED;
      },
    },
  );
  trader = createTrader(h.deps);
  await trader.start(BUY);
  assert.equal(h.executes().length, 0);
  assert.equal(h.store.map.size, 0);
  assert.equal(h.steps.at(-1)?.kind, "signing");
});

test("a broken kept entry reads as none", () => {
  const store = memoryStore();
  assert.equal(readPending(store), null);
  store.setItem(PENDING_KEY, "{not json");
  assert.equal(readPending(store), null);
  store.setItem(PENDING_KEY, JSON.stringify({ ...keptSwap, requestId: "bad id!" }));
  assert.equal(readPending(store), null);
  assert.equal(readPending(null), null);
});

test("a sell sends the raw units of the part, rounded down, and all of it for 100%", () => {
  assert.equal(sellAmount("1001", 1), "1001");
  assert.equal(sellAmount("1001", 0.5), "500");
  assert.equal(sellAmount("1001", 0.25), "250");
  assert.equal(sellAmount("18446744073709551615", 0.5), "9223372036854775807");
  assert.equal(sellAmount("3", 0.25), null);
  assert.equal(sellAmount("0", 1), null);
  assert.equal(sellAmount("1.5", 1), null);
  assert.equal(sellAmount("100", 0), null);
});

const BEST = { usd: 5, best: { mint: MINT, coinId: "coca-cola-xstock", issuer: "xStocks", shares: 0.051912, outAmount: "51912" }, others: [], saveUsd: null, refPriceUsd: 96.3, attribution: "Data by CoinGecko API" as const };
const HOLDING = {
  mint: MINT,
  rwaId: "coca-cola",
  coinId: "coca-cola-xstock",
  symbol: "KOx",
  name: "Coca-Cola xStock",
  brand: "Coca-Cola",
  ticker: "KO",
  uiAmount: 0.2,
  rawAmount: "200000",
  decimals: 6,
  shares: 0.2,
  valueUsd: 19.26,
  pnlUsd: null,
  sellOptions: [
    { fraction: 0.25, valueUsd: 4.815, shares: 0.05, tooSmall: false },
    { fraction: 0.5, valueUsd: 9.63, shares: 0.1, tooSmall: false },
    { fraction: 1, valueUsd: 19.26, shares: 0.2, tooSmall: false },
  ],
};
const KO = { name: "Coca-Cola", symbol: "KO" };

test("the buy plan orders the best mint for the USD amount and shows USDC first, then the estimated shares", () => {
  assert.deepEqual(buyPlan("5", BEST, KO), {
    side: "buy",
    brand: "Coca-Cola",
    symbol: "KO",
    mint: MINT,
    amount: "5",
    rows: [
      ["You pay", "5.00 USDC"],
      ["You get about", "0.05191 KO"],
    ],
  });
  assert.equal(buyPlan("12.50", BEST, KO)?.amount, "12.50");
  assert.equal(buyPlan("5", { ...BEST, best: null }, KO), null);
});

test("the sell plan orders the raw units of the part and shows USDC first, then the shares", () => {
  assert.deepEqual(sellPlan(0.5, HOLDING, KO), {
    side: "sell",
    brand: "Coca-Cola",
    symbol: "KO",
    mint: MINT,
    amount: "100000",
    rows: [
      ["You get about", "9.63 USDC"],
      ["You sell", "0.1 KO"],
    ],
  });
  assert.equal(sellPlan(1, HOLDING, KO)?.amount, "200000");
  assert.equal(sellPlan(0.25, { ...HOLDING, rawAmount: "3" }, KO), null);
});
