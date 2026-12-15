import assert from "node:assert/strict";
import { test } from "node:test";
import { STATUS } from "@owndex/core/http.ts";
import { MESSAGES, post } from "./api.ts";
import {
  BUSY_ELSEWHERE,
  EXECUTE_TIMEOUT_MS,
  MAX_TRIES,
  NO_STORAGE,
  NOT_KEPT,
  NOT_SENT,
  NOT_SIGNED,
  ORDER_TIMEOUT_MS,
  QUOTE_TTL_MS,
  PENDING_KEY,
  RETRY_MS,
  SIGNED_OUT,
  UNFINISHED,
  WALLET_CHANGED,
  balancesOf,
  buyPlan,
  orderOf,
  planRows,
  repriced,
  createTrader,
  readPending,
  sellAmount,
  sellPlan,
  type Locks,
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
const BUY: TradeInput = { side: "buy", brand: "Coca-Cola", symbol: "KO", mint: MINT, amount: "5", expectedOut: "51912" };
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
type Options = { onOrder?(w: Wallet): void; onSign?(w: Wallet): Promise<Uint8Array>; onExecute?(): void; store?: ReturnType<typeof memoryStore>; locks?: Locks };

function harness(answers: { order?: Answer[]; execute?: Answer[] }, opts: Options = {}) {
  const calls: Array<{ path: string; body: Record<string, string> }> = [];
  const steps: TradeStep[] = [];
  const sleeps: number[] = [];
  const signed: Uint8Array[] = [];
  const keptAtExecute: Array<string | undefined> = [];
  const timeouts: number[] = [];
  const timers: AbortController[] = [];
  const store = opts.store ?? memoryStore();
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
    if (route === "execute") keptAtExecute.push(readPending(store, WALLET)?.requestId);
    const list = answers[route] ?? [];
    const answer = list[Math.min(counts[route]++, list.length - 1)];
    if (route === "order") opts.onOrder?.(wallet);
    if (route === "execute") opts.onExecute?.();
    if (init?.signal?.aborted) throw init.signal.reason;
    return answer(init ?? {});
  }) as typeof fetch;
  const deps = {
    post: <T>(path: string, body: unknown, signal: AbortSignal) => post<T>(path, body, fetcher, signal),
    wallet: () => wallet,
    store,
    locks: opts.locks ?? null,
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

const KEY = PENDING_KEY + WALLET;

/**
 * A lock manager like `navigator.locks` for one lock name: a request with `ifAvailable` gets null while the lock is held, any
 * other request waits for it until its `signal` aborts. As in a browser, a granted callback runs after the call returns.
 */
function lockManager(): Locks {
  let held: Promise<void> | null = null;
  return {
    async request(_name, options, callback) {
      while (held) {
        if (options.ifAvailable) return callback(null);
        const busy: Promise<void> = held;
        await new Promise<void>((resolve, reject) => {
          void busy.then(resolve);
          options.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
        });
      }
      let release!: () => void;
      held = new Promise<void>((resolve) => (release = resolve));
      try {
        await Promise.resolve();
        return await callback({});
      } finally {
        held = null;
        release();
      }
    },
  };
}

test("a buy orders, signs the order bytes, executes the signed bytes and ends with the signature", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, LANDED)] });
  assert.equal(await createTrader(h.deps).start(BUY), true);
  assert.deepEqual(h.orders().map((c) => c.body), [{ wallet: WALLET, side: "buy", mint: MINT, amount: "5" }]);
  assert.deepEqual(h.signed, [UNSIGNED]);
  assert.deepEqual(h.executes().map((c) => c.body), [{ requestId: "req-1", signedTransaction: SIGNED_B64 }]);
  assert.deepEqual(h.steps, [
    { kind: "ordering" },
    { kind: "signing" },
    { kind: "sending", tries: 1, swap: { side: "buy", brand: "Coca-Cola", symbol: "KO" }, out: "51912" },
    { kind: "done", ok: true, signature: "sigFee1", swap: { side: "buy", brand: "Coca-Cola", symbol: "KO" }, out: "51912" },
  ]);
  assert.equal(h.store.map.size, 0);
});

test("a landed swap that failed on chain ends as done, not ok, and drops the kept swap", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, { ...LANDED, status: "Failed", code: null, error: "The swap failed" })] });
  await createTrader(h.deps).start(BUY);
  assert.deepEqual(h.steps.at(-1), { kind: "done", ok: false, signature: "sigFee1", swap: { side: "buy", brand: "Coca-Cola", symbol: "KO" }, out: "51912" });
  assert.equal(h.store.map.size, 0);
});

test("a reload resumes execute with the kept requestId and sends no order", async () => {
  const h = harness({ execute: [json(200, { ...LANDED, requestId: "req-kept" })] });
  h.store.setItem(KEY, JSON.stringify(keptSwap));
  assert.equal(await createTrader(h.deps).resume(), true);
  assert.equal(h.orders().length, 0);
  assert.deepEqual(h.executes().map((c) => c.body), [{ requestId: "req-kept", signedTransaction: SIGNED_B64 }]);
  assert.equal(h.store.map.size, 0);
});

test("a new buy while a swap is kept settles the kept swap and never orders", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, { ...LANDED, requestId: "req-kept" })] });
  h.store.setItem(KEY, JSON.stringify(keptSwap));
  await createTrader(h.deps).start(BUY);
  assert.equal(h.orders().length, 0);
  assert.deepEqual(h.executes().map((c) => c.body.requestId), ["req-kept"]);
  const label = { side: "buy", brand: "Coca-Cola", symbol: "KO" };
  assert.deepEqual(h.steps, [
    { kind: "sending", tries: 1, swap: label, out: null },
    { kind: "done", ok: true, signature: "sigFee1", swap: label, out: null },
  ]);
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
  assert.equal(readPending(h.store, WALLET)?.requestId, "req-1");
});

test("two traders on one store and one browser lock: the second start orders nothing and says that another order runs", async () => {
  const store = memoryStore();
  const locks = lockManager();
  const a = harness({ order: [json(200, ORDER)], execute: [json(200, LANDED)] }, { store, locks });
  const b = harness({ order: [json(200, { ...ORDER, requestId: "req-b" })], execute: [json(200, LANDED)] }, { store, locks });
  const [ranA, ranB] = await Promise.all([createTrader(a.deps).start(BUY), createTrader(b.deps).start(BUY)]);
  assert.deepEqual([ranA, ranB], [true, false]);
  assert.equal(a.orders().length, 1);
  assert.equal(b.calls.length, 0);
  assert.deepEqual(b.steps, [{ kind: "error", message: BUSY_ELSEWHERE }]);
  assert.equal(a.steps.at(-1)?.kind, "done");
  assert.equal(store.map.size, 0);
});

test("without a browser lock, a second flow never overwrites the kept swap: it never sends its own swap and settles the kept one", async () => {
  const store = memoryStore();
  const a = harness({ order: [json(200, ORDER)], execute: [fail("OUTCOME_UNKNOWN", 409), json(200, LANDED)] }, { store });
  const b = harness({ order: [json(200, { ...ORDER, requestId: "req-b" })], execute: [json(200, LANDED)] }, { store });
  await Promise.all([createTrader(a.deps).start(BUY), createTrader(b.deps).start(BUY)]);
  assert.equal(b.signed.length, 1);
  assert.deepEqual(b.executes().map((c) => c.body.requestId), ["req-1"]);
  assert.deepEqual(a.executes().map((c) => c.body.requestId), ["req-1", "req-1"]);
  assert.deepEqual(b.keptAtExecute, ["req-1"]);
  assert.deepEqual(b.steps.filter((s) => s.kind === "sending" || s.kind === "done").map((s) => "out" in s && s.out), [null, null]);
  assert.equal(store.map.size, 0);
});

test("a settled swap drops only its own entry: a newer kept swap of the wallet stays", async () => {
  const store = memoryStore();
  const newer = { ...keptSwap, requestId: "req-newer" };
  const h = harness(
    { execute: [json(200, { ...LANDED, requestId: "req-kept" })] },
    {
      store,
      onExecute: () => store.setItem(KEY, JSON.stringify(newer)),
    },
  );
  store.setItem(KEY, JSON.stringify(keptSwap));
  await createTrader(h.deps).resume();
  assert.equal(h.steps.at(-1)?.kind, "done");
  assert.deepEqual(readPending(store, WALLET), newer);
});

test("a final error drops only its own entry: a newer kept swap of the wallet stays", async () => {
  const store = memoryStore();
  const newer = { ...keptSwap, requestId: "req-newer" };
  const h = harness({ execute: [fail("SWAP_PENDING", 409)] }, { store, onExecute: () => store.setItem(KEY, JSON.stringify(newer)) });
  store.setItem(KEY, JSON.stringify(keptSwap));
  await createTrader(h.deps).resume();
  assert.equal(h.steps.at(-1)?.kind, "ended");
  assert.deepEqual(readPending(store, WALLET), newer);
});

test("resume and start act only on the kept swap of the signed-in wallet; another wallet's swap is left alone and not shown", async () => {
  const theirs = { ...keptSwap, wallet: OTHER, requestId: "req-theirs" };
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, LANDED)] });
  h.store.setItem(PENDING_KEY + OTHER, JSON.stringify(theirs));
  const trader = createTrader(h.deps);
  assert.equal(await trader.resume(), true);
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.steps, []);
  await trader.start(BUY);
  assert.deepEqual(h.executes().map((c) => c.body.requestId), ["req-1"]);
  assert.deepEqual(readPending(h.store, OTHER), theirs);
  h.wallet.address = null;
  await trader.resume();
  assert.equal(h.executes().length, 1);
});

test("a kept entry that lacks a field, or has a field of the wrong type, reads as none", () => {
  const store = memoryStore();
  store.setItem(KEY, JSON.stringify(keptSwap));
  assert.deepEqual(readPending(store, WALLET), keptSwap);
  for (const field of ["wallet", "brand", "symbol", "signedTransaction", "requestId", "side"] as const) {
    const { [field]: _, ...without } = keptSwap;
    store.setItem(KEY, JSON.stringify(without));
    assert.equal(readPending(store, WALLET), null, `no ${field}`);
    store.setItem(KEY, JSON.stringify({ ...keptSwap, [field]: 7 }));
    assert.equal(readPending(store, WALLET), null, `${field} as a number`);
  }
  store.setItem(KEY, JSON.stringify({ ...keptSwap, side: "hold" }));
  assert.equal(readPending(store, WALLET), null);
});

test("an entry of another wallet under this wallet's key reads as none", () => {
  const store = memoryStore();
  store.setItem(KEY, JSON.stringify({ ...keptSwap, wallet: OTHER }));
  assert.equal(readPending(store, WALLET), null);
});

test("a run stopped before it gets the lock sends nothing, and the next run settles the kept swap", async () => {
  const h = harness({ execute: [json(200, { ...LANDED, requestId: "req-kept" })] }, { locks: lockManager() });
  h.store.setItem(KEY, JSON.stringify(keptSwap));
  const trader = createTrader(h.deps);
  const first = trader.resume();
  trader.stop();
  const second = trader.resume();
  await Promise.all([first, second]);
  assert.deepEqual(h.executes().map((c) => c.body.requestId), ["req-kept"]);
  assert.equal(h.steps.at(-1)?.kind, "done");
});

test("a resume waits for a run that is stopping, then settles the kept swap", async () => {
  let called!: () => void;
  const calling = new Promise<void>((resolve) => (called = resolve));
  const h = harness({ execute: [hang(() => called()), json(200, { ...LANDED, requestId: "req-kept" })] }, { locks: lockManager() });
  h.store.setItem(KEY, JSON.stringify(keptSwap));
  const trader = createTrader(h.deps);
  const first = trader.resume();
  await calling;
  trader.stop();
  assert.equal(await trader.resume(), true);
  await first;
  assert.deepEqual(h.executes().map((c) => c.body.requestId), ["req-kept", "req-kept"]);
  assert.equal(h.steps.at(-1)?.kind, "done");
  assert.equal(h.store.map.size, 0);
});

test("a start while a resume of the same trader waits for the lock says that another order runs and orders nothing; a stop of the waiting resume says nothing", async () => {
  let called!: () => void;
  const calling = new Promise<void>((resolve) => (called = resolve));
  const locks = lockManager();
  const store = memoryStore();
  const other = harness({ execute: [hang(() => called())] }, { store, locks });
  const h = harness({ order: [json(200, ORDER)] }, { store, locks });
  store.setItem(KEY, JSON.stringify(keptSwap));
  const otherTrader = createTrader(other.deps);
  const otherRun = otherTrader.resume();
  await calling;
  const trader = createTrader(h.deps);
  const waiting = trader.resume();
  assert.equal(await trader.start(BUY), false);
  assert.deepEqual(h.steps, [{ kind: "error", message: BUSY_ELSEWHERE }]);
  assert.equal(h.orders().length, 0);
  trader.stop();
  otherTrader.stop();
  await Promise.all([waiting, otherRun]);
  assert.deepEqual(h.steps, [{ kind: "error", message: BUSY_ELSEWHERE }]);
  assert.equal(h.executes().length, 0);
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

test("a storage that throws on write orders nothing and never asks the wallet", async () => {
  const store = memoryStore();
  store.setItem = () => {
    throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
  };
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, LANDED)] }, { store });
  await createTrader(h.deps).start(BUY);
  assert.deepEqual(h.steps, [{ kind: "error", message: NO_STORAGE }]);
  assert.equal(h.calls.length, 0);
  assert.equal(h.signed.length, 0);
});

test("a browser without storage orders nothing and never asks the wallet", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, LANDED)] });
  await createTrader({ ...h.deps, store: null }).start(BUY);
  assert.deepEqual(h.steps, [{ kind: "error", message: NO_STORAGE }]);
  assert.equal(h.calls.length, 0);
  assert.equal(h.signed.length, 0);
});

test("a signed swap that does not read back from storage is never sent", async () => {
  const writes: Array<(store: ReturnType<typeof memoryStore>) => void> = [
    (store) => {
      store.setItem = (k, v) => {
        if (k === KEY) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        store.map.set(k, v);
      };
    },
    (store) => {
      store.setItem = (k, v) => void (k === KEY || store.map.set(k, v));
    },
  ];
  for (const breakWrite of writes) {
    const store = memoryStore();
    breakWrite(store);
    const h = harness({ order: [json(200, ORDER)], execute: [json(200, LANDED)] }, { store });
    await createTrader(h.deps).start(BUY);
    assert.equal(h.signed.length, 1);
    assert.deepEqual(h.steps.at(-1), { kind: "error", message: NOT_KEPT });
    assert.equal(h.executes().length, 0);
  }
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
    h.store.setItem(KEY, JSON.stringify(keptSwap));
    await createTrader(h.deps).resume();
    const seen = h.executes().length === 2 ? "retry" : readPending(h.store, WALLET) ? "stop" : "final";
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
  assert.equal(readPending(h.store, WALLET)?.requestId, "req-1");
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
  assert.equal(readPending(store, WALLET), null);
  store.setItem(KEY, "{not json");
  assert.equal(readPending(store, WALLET), null);
  store.setItem(KEY, JSON.stringify({ ...keptSwap, requestId: "bad id!" }));
  assert.equal(readPending(store, WALLET), null);
  assert.equal(readPending(null, WALLET), null);
  store.setItem(KEY, JSON.stringify(keptSwap));
  assert.equal(readPending(store, null), null);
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

test("the buy plan orders the best mint for the amount text and shows USDC first, then the estimated shares", () => {
  const plan = buyPlan("5", BEST, KO, 1000);
  assert.deepEqual(plan, {
    side: "buy",
    brand: "Coca-Cola",
    symbol: "KO",
    mint: MINT,
    amount: "5",
    expectedOut: "51912",
    given: ["You pay", "5.00 USDC"],
    perUnit: 0.051912 / 51912,
    quotedAt: 1000,
  });
  assert.deepEqual(planRows(plan!), [
    ["You pay", "5.00 USDC"],
    ["You get about", "0.05191 KO"],
  ]);
  assert.equal(buyPlan("12.50", BEST, KO, 1000)?.amount, "12.50");
  assert.equal(buyPlan("5", { ...BEST, best: null }, KO, 1000), null);
});

test("the sell plan orders the raw units of the part, confirms the USDC value in raw units, and shows USDC first", () => {
  const plan = sellPlan(0.5, HOLDING, KO, 1000);
  assert.deepEqual(plan, {
    side: "sell",
    brand: "Coca-Cola",
    symbol: "KO",
    mint: MINT,
    amount: "100000",
    expectedOut: "9630000",
    given: ["You sell", "0.1 KO"],
    perUnit: 1e-6,
    quotedAt: 1000,
  });
  assert.deepEqual(planRows(plan!), [
    ["You get about", "9.63 USDC"],
    ["You sell", "0.1 KO"],
  ]);
  assert.equal(sellPlan(1, HOLDING, KO, 1000)?.amount, "200000");
  assert.equal(sellPlan(0.25, { ...HOLDING, rawAmount: "3" }, KO, 1000), null);
  const noValue = { ...HOLDING, sellOptions: HOLDING.sellOptions.map((o) => ({ ...o, valueUsd: null })) };
  assert.equal(sellPlan(0.5, noValue, KO, 1000)?.expectedOut, null);
  assert.deepEqual(planRows(sellPlan(0.5, noValue, KO, 1000)!)[0], ["You get about", "–"]);
});

test("the rows of a placed order show its real output, and a repriced plan confirms that output from now on", () => {
  const plan = buyPlan("5", BEST, KO, 1000)!;
  assert.deepEqual(planRows(plan, "103824")[1], ["You get about", "0.1038 KO"]);
  const sell = sellPlan(0.5, HOLDING, KO, 1000)!;
  assert.deepEqual(planRows(sell, "9100000")[0], ["You get about", "9.10 USDC"]);
  const again = repriced(plan, "50000", 5000);
  assert.equal(again.expectedOut, "50000");
  assert.equal(again.quotedAt, 5000);
  assert.deepEqual(planRows(again)[1], ["You get about", "0.05 KO"]);
});

test("a confirmed amount older than 20 s goes to the order as not confirmed", () => {
  const plan = buyPlan("5", BEST, KO, 1000)!;
  assert.equal(QUOTE_TTL_MS, 20000);
  assert.equal(orderOf(plan, 1000 + QUOTE_TTL_MS).expectedOut, "51912");
  assert.equal(orderOf(plan, 1000 + QUOTE_TTL_MS + 1).expectedOut, null);
  assert.equal(orderOf(plan, 1000).amount, "5");
});

test("an order more than 2% below the confirmed amount stops before the signature; 2% or less goes on", async () => {
  const low = harness({ order: [json(200, { ...ORDER, outAmount: "50873" })], execute: [json(200, LANDED)] });
  await createTrader(low.deps).start(BUY);
  assert.deepEqual(low.steps, [{ kind: "ordering" }, { kind: "moved", out: "50873" }]);
  assert.equal(low.signed.length, 0);
  assert.equal(low.store.map.size, 0);
  const near = harness({ order: [json(200, { ...ORDER, outAmount: "50874" })], execute: [json(200, LANDED)] });
  await createTrader(near.deps).start(BUY);
  assert.equal(near.signed.length, 1);
  assert.deepEqual(near.steps.at(-1), { kind: "done", ok: true, signature: "sigFee1", swap: { side: "buy", brand: "Coca-Cola", symbol: "KO" }, out: "50874" });
});

test("an order with no confirmed amount stops before the signature and shows its real amount", async () => {
  const h = harness({ order: [json(200, ORDER)], execute: [json(200, LANDED)] });
  await createTrader(h.deps).start({ ...BUY, expectedOut: null });
  assert.deepEqual(h.steps.at(-1), { kind: "moved", out: "51912" });
  assert.equal(h.signed.length, 0);
  assert.equal(h.executes().length, 0);
});

test("the brand balances change with a trade and not with a price", () => {
  const before = balancesOf([HOLDING], "coca-cola");
  assert.equal(before, `${MINT}:200000`);
  assert.equal(balancesOf([{ ...HOLDING, valueUsd: 25, pnlUsd: 3 }], "coca-cola"), before);
  assert.notEqual(balancesOf([{ ...HOLDING, rawAmount: "250000" }], "coca-cola"), before);
  assert.notEqual(balancesOf([], "coca-cola"), before);
  assert.equal(balancesOf([HOLDING], "apple"), "");
});
