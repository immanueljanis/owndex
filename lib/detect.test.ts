import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { clearCache } from "./cache.ts";
import { clearRateLimits } from "./rate-limit.ts";
import { loadRwaList, type RwaEntry } from "./rwa.ts";
import { DETECT_BODY_BYTES, detectBrand, handleDetect, ownerOf, type Detection } from "./detect.ts";
import { POST } from "../server/routes/detect.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000000d", "hex").toString("base64");
const JPEG = Buffer.from("ffd8ffe000104a4649460001", "hex").toString("base64");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from("24000000", "hex"), Buffer.from("WEBPVP8 ")]).toString("base64");
const KO_ANSWER = {
  brand: "Coca-Cola",
  parentCompany: "The Coca-Cola Company",
  ticker: "KO",
  item: "330 ml can of Coca-Cola",
  itemPriceUsd: 1.5,
  confidence: 0.9,
};
const EMPTY: Detection = { brand: null, parentCompany: null, ticker: null, item: null, itemPriceUsd: null, confidence: 0 };
const KO: Detection = KO_ANSWER;
const rwaList = readFileSync(new URL("./__fixtures__/rwas-list.json", import.meta.url), "utf8");
const saved = {
  COINGECKO_API_KEY: process.env.COINGECKO_API_KEY,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  DETECT_MODEL: process.env.DETECT_MODEL,
  AI_DAILY_CAP: process.env.AI_DAILY_CAP,
  ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
  ANTHROPIC_LOG: process.env.ANTHROPIC_LOG,
};

beforeEach(() => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.DETECT_MODEL;
  delete process.env.AI_DAILY_CAP;
  delete process.env.ANTHROPIC_BASE_URL;
  delete process.env.ANTHROPIC_LOG;
  clearCache();
  clearRateLimits();
});

after(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  clearRateLimits();
});

function message(stopReason: string, content: unknown[]) {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    stop_reason: stopReason,
    stop_details: stopReason === "refusal" ? { type: "refusal", category: null, explanation: null } : null,
    usage: { input_tokens: 10, output_tokens: 10 },
  };
}

function answer(value: unknown) {
  return message("end_turn", [{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text: JSON.stringify(value) }]);
}

function fakeClient(reply: unknown | (() => Promise<unknown>)) {
  const calls: any[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: unknown) => {
          calls.push(params);
          return typeof reply === "function" ? (reply as () => Promise<unknown>)() : reply;
        },
      },
    },
  };
  return { client: client as never, calls };
}

const PNG_IMAGE = { base64: PNG, mediaType: "image/png" } as const;

test("detectBrand returns the structured fields", async () => {
  const { client, calls } = fakeClient(answer(KO_ANSWER));
  assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), KO);
  assert.equal(calls.length, 1);
  const params = calls[0];
  assert.equal(params.model, "claude-opus-5-5");
  assert.deepEqual(params.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(params.fallbacks, "default");
  assert.equal(params.output_config.effort, "low");
  assert.equal(params.output_config.format.type, "json_schema");
  assert.deepEqual(params.output_config.format.schema.required, ["brand", "parentCompany", "ticker", "item", "itemPriceUsd", "confidence"]);
  assert.equal(params.output_config.format.schema.additionalProperties, false);
  assert.ok(!("thinking" in params));
  assert.ok(!("tool_choice" in params));
  assert.deepEqual(params.messages[0].content[0], { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } });
  assert.equal(params.messages[0].content[1].type, "text");
});

test("detectBrand uses DETECT_MODEL, and a model in deps wins over it", async () => {
  process.env.DETECT_MODEL = "claude-haiku-5-5";
  const { client, calls } = fakeClient(answer(KO_ANSWER));
  await detectBrand(PNG_IMAGE, { client });
  await detectBrand(PNG_IMAGE, { client, model: "claude-sonnet-5-5" });
  assert.deepEqual(calls.map((c) => c.model), ["claude-haiku-5-5", "claude-sonnet-5-5"]);
});

test("detectBrand sends server-side fallbacks to an Opus model only", async () => {
  const { client, calls } = fakeClient(answer(KO_ANSWER));
  for (const model of ["claude-opus-5-5", "claude-opus-5", "claude-haiku-5-5", "claude-sonnet-5-5"]) {
    await detectBrand(PNG_IMAGE, { client, model });
  }
  const sent = calls.map((c) => [c.model, c.betas, c.fallbacks, "betas" in c, "fallbacks" in c]);
  assert.deepEqual(sent, [
    ["claude-opus-5-5", ["server-side-fallback-2026-07-01"], "default", true, true],
    ["claude-opus-5", ["server-side-fallback-2026-07-01"], "default", true, true],
    ["claude-haiku-5-5", undefined, undefined, false, false],
    ["claude-sonnet-5-5", undefined, undefined, false, false],
  ]);
});

test("detectBrand returns nulls on a refusal", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { client } = fakeClient(message("refusal", []));
  assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), EMPTY);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["detect: no usable answer, stop_reason refusal"]]);
});

test("detectBrand reads the last text block after a fallback", async () => {
  const { client } = fakeClient(
    message("end_turn", [
      { type: "text", text: '{"brand":"Pep' },
      { type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-5" } },
      { type: "text", text: JSON.stringify(KO_ANSWER) },
    ]),
  );
  assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), KO);
});

test("detectBrand returns nulls and logs only the stop reason for an answer it cannot use", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const secret = "SECRET-PHOTO-TEXT";
  const replies = [
    message("end_turn", [{ type: "text", text: `not json ${secret}` }]),
    message("end_turn", []),
    message("max_tokens", [{ type: "text", text: `{"brand":"${secret}` }]),
    message("refusal", [{ type: "text", text: JSON.stringify({ ...KO_ANSWER, brand: secret }) }]),
    answer({ ...KO_ANSWER, confidence: "high", brand: secret }),
    answer({ ...KO_ANSWER, ticker: 5, brand: secret }),
    answer({ ...KO_ANSWER, itemPriceUsd: "1.50", brand: secret }),
    answer([secret]),
    answer(null),
  ];
  for (const reply of replies) {
    const { client } = fakeClient(reply);
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), EMPTY, JSON.stringify(reply));
  }
  assert.equal(log.mock.callCount(), replies.length);
  assert.equal(log.mock.calls[2].arguments[0], "detect: no usable answer, stop_reason max_tokens");
  for (const call of log.mock.calls) {
    assert.match(call.arguments[0], /^detect: /);
    assert.doesNotMatch(JSON.stringify(call.arguments), new RegExp(secret));
  }
});

test("detectBrand clamps the confidence, cuts long text and drops a bad price", async () => {
  const long = "x".repeat(150);
  const cases: Array<[unknown, Partial<Detection>]> = [
    [{ ...KO_ANSWER, confidence: 7 }, { confidence: 1 }],
    [{ ...KO_ANSWER, confidence: -2 }, { confidence: 0 }],
    [{ ...KO_ANSWER, brand: long, item: `  ${long}` }, { brand: "x".repeat(100), item: "x".repeat(100) }],
    [{ ...KO_ANSWER, ticker: "  ", parentCompany: "" }, { ticker: null, parentCompany: null }],
    [{ ...KO_ANSWER, itemPriceUsd: -1 }, { itemPriceUsd: null }],
    [{ ...KO_ANSWER, extra: "ignored" }, {}],
  ];
  for (const [reply, change] of cases) {
    const { client } = fakeClient(answer(reply));
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), { ...KO, ...change }, JSON.stringify(change));
  }
});

test("detectBrand removes invisible and line break characters and cuts text by code points", async () => {
  const cut = `${"x".repeat(99)}\u{1F600}`;
  const { client } = fakeClient(
    answer({ ...KO_ANSWER, brand: "\u202eCoca\u200b-Cola\u2028", parentCompany: "\u200e\u2029\u0000", item: `${cut}tail`, ticker: "K\u2066O\u00ad" }),
  );
  const detection = await detectBrand(PNG_IMAGE, { client });
  assert.deepEqual(detection, { ...KO, brand: "Coca-Cola", parentCompany: null, item: cut, ticker: "KO" });
  assert.ok(detection.item?.isWellFormed());
});

test("detectBrand maps an SDK failure to UPSTREAM_ERROR and never logs the upstream text", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { client } = fakeClient(async () => {
    throw new Error("upstream body sk-ant-SECRET");
  });
  await assert.rejects(detectBrand(PNG_IMAGE, { client }), { code: "UPSTREAM_ERROR", message: "Brand detection request failed" });
  assert.equal(log.mock.callCount(), 1);
  assert.match(log.mock.calls[0].arguments[0], /^detect: /);
  assert.doesNotMatch(JSON.stringify(log.mock.calls[0].arguments), /SECRET/);
});

test("detectBrand without ANTHROPIC_API_KEY throws CONFIG_MISSING before any request", async () => {
  await assert.rejects(detectBrand(PNG_IMAGE), { code: "CONFIG_MISSING" });
});

/**
 * Fakes for handleDetect. It also sets a placeholder ANTHROPIC_API_KEY, because handleDetect checks the key before the
 * budget; the fake `detect` never sends a request, and beforeEach removes the key again.
 */
/**
 * Starts a local HTTP server in place of the Claude API and points the real SDK client at it through ANTHROPIC_BASE_URL.
 * Every request gets a 500 that allows a fast retry (`retry-after-ms: 1`), so a client that retries shows it in `requests`.
 * No request leaves the machine, and no Claude call is billed.
 */
async function fakeApi(t: { after(fn: () => void): void }): Promise<{ requests: () => number }> {
  let count = 0;
  const server = createServer((req, res) => {
    count++;
    req.resume();
    res.writeHead(500, { "content-type": "application/json", "retry-after-ms": "1" });
    res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "fake upstream" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
  return { requests: () => count };
}

test("detectBrand makes one attempt per call, so one ai budget unit pays for one Claude request", async (t) => {
  t.mock.method(console, "error", () => {});
  const api = await fakeApi(t);
  await assert.rejects(detectBrand(PNG_IMAGE), { code: "UPSTREAM_ERROR" });
  assert.equal(api.requests(), 1);
});

test("detectBrand keeps the SDK at log level warn even when ANTHROPIC_LOG is debug", async (t) => {
  const logs = (["debug", "info", "log", "warn", "error"] as const).map((level) => t.mock.method(console, level, () => {}));
  const api = await fakeApi(t);
  process.env.ANTHROPIC_LOG = "debug";
  await assert.rejects(detectBrand(PNG_IMAGE), { code: "UPSTREAM_ERROR" });
  assert.equal(api.requests(), 1);
  const lines = logs.flatMap((log) => log.mock.calls.map((c) => JSON.stringify(c.arguments)));
  assert.deepEqual(lines, ['["detect: request failed, status 500"]']);
});

function handleDeps(
  detection: Detection,
  brand: () => Promise<{ tradable: boolean; usd: number | null }> = async () => ({ tradable: true, usd: 61.25 }),
  list: () => Promise<RwaEntry[]> = () => loadRwaList({ fetch: async () => new Response(rwaList) }),
) {
  process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
  const calls = { detect: 0, list: 0, brand: [] as string[] };
  const deps = {
    detect: async () => {
      calls.detect++;
      return detection;
    },
    loadRwaList: async () => {
      calls.list++;
      return list();
    },
    getBrand: async (id: string) => {
      calls.brand.push(id);
      const { tradable, usd } = await brand();
      return { tradable, price: { usd, change24hPct: null, change7dPct: null, change1yPct: null } };
    },
  };
  return { calls, deps };
}

function body(base64: string, mediaType = "image/png"): unknown {
  return { image: { base64, mediaType } };
}

test("handleDetect rejects an oversized image", async () => {
  const { calls, deps } = handleDeps(KO);
  const padded = (length: number) => PNG + "A".repeat(length - PNG.length);
  for (const base64 of [padded(2_000_001), padded(2_000_004)]) {
    await assert.rejects(handleDetect(body(base64), deps), { code: "INVALID_INPUT" }, String(base64.length));
  }
  assert.equal(calls.detect, 0);
  assert.equal((await handleDetect(body(padded(2_000_000)), deps)).ticker, "KO");
});

test("handleDetect rejects a bad media type", async () => {
  const { calls, deps } = handleDeps(KO);
  for (const mediaType of ["image/gif", "IMAGE/PNG", "", 5, null]) {
    await assert.rejects(handleDetect(body(PNG, mediaType as string), deps), { code: "INVALID_INPUT" }, String(mediaType));
  }
  assert.equal(calls.detect, 0);
});

test("handleDetect rejects a body that is not a base64 image of the declared type", async () => {
  const { calls, deps } = handleDeps(KO);
  const bad: unknown[] = [
    null,
    "text",
    [],
    {},
    { image: null },
    { image: "x" },
    body(""),
    body(5 as never),
    body(`${PNG.slice(0, -4)}AA$A`),
    body(`${PNG}A`),
    body(`${PNG}\nAAA`),
    body(JPEG, "image/png"),
    body(PNG, "image/jpeg"),
    body(PNG, "image/webp"),
    body(Buffer.from("RIFF0000WAVEfmt ").toString("base64"), "image/webp"),
  ];
  for (const value of bad) {
    await assert.rejects(handleDetect(value, deps), { code: "INVALID_INPUT" }, JSON.stringify(value));
  }
  assert.equal(calls.detect, 0);
  for (const [base64, mediaType] of [[PNG, "image/png"], [JPEG, "image/jpeg"], [WEBP, "image/webp"], [`${PNG}AA==`, "image/png"]]) {
    assert.equal((await handleDetect(body(base64, mediaType), deps)).ticker, "KO", mediaType);
  }
});

test("handleDetect spends the ai budget after validation and before the Claude call", async () => {
  process.env.AI_DAILY_CAP = "1";
  const { calls, deps } = handleDeps(KO);
  await assert.rejects(handleDetect(body(PNG, "image/gif"), deps), { code: "INVALID_INPUT" });
  await handleDetect(body(PNG), deps);
  await assert.rejects(handleDetect(body(PNG), deps), { code: "BUSY" });
  assert.equal(calls.detect, 1);
});

test("handleDetect without ANTHROPIC_API_KEY throws CONFIG_MISSING and spends no budget", async () => {
  process.env.AI_DAILY_CAP = "1";
  const { calls, deps } = handleDeps(KO);
  delete process.env.ANTHROPIC_API_KEY;
  await assert.rejects(handleDetect(body(PNG), deps), { code: "CONFIG_MISSING" });
  await assert.rejects(handleDetect(body(PNG), deps), { code: "CONFIG_MISSING" });
  assert.equal(calls.detect, 0);
  process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
  assert.equal((await handleDetect(body(PNG), deps)).ticker, "KO");
  await assert.rejects(handleDetect(body(PNG), deps), { code: "BUSY" });
});

test("handleDetect keeps a paid detection when the brand match fails", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const failures: Array<() => Promise<RwaEntry[]>> = [
    async () => {
      throw new Error("CoinGecko body SECRET-UPSTREAM");
    },
    async () => [null as never],
  ];
  for (const list of failures) {
    const { calls, deps } = handleDeps(KO, undefined, list);
    assert.deepEqual(await handleDetect(body(PNG), deps), {
      ...KO,
      match: null,
      tradable: null,
      priceUsd: null,
      kind: "no-stock",
      ownedBy: null,
      attribution: "Data by CoinGecko API",
    });
    assert.equal(calls.detect, 1);
    assert.deepEqual(calls.brand, []);
  }
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [
    ["detect: brand match failed, answering without a match"],
    ["detect: brand match failed, answering without a match"],
  ]);
});

test("handleDetect gives no match under confidence 0.5", async () => {
  const { calls, deps } = handleDeps({ ...KO, confidence: 0.49 });
  assert.deepEqual(await handleDetect(body(PNG), deps), {
    ...KO,
    confidence: 0.49,
    match: null,
    tradable: null,
    priceUsd: null,
    kind: "no-stock",
    ownedBy: null,
    attribution: "Data by CoinGecko API",
  });
  assert.equal(calls.list, 0);
  assert.deepEqual(calls.brand, []);
});

test("handleDetect matches Coca-Cola with price and tradable", async () => {
  const { calls, deps } = handleDeps({ ...KO, confidence: 0.5 });
  assert.deepEqual(await handleDetect(body(PNG), deps), {
    ...KO,
    confidence: 0.5,
    match: { id: "coca-cola", name: "Coca-Cola", symbol: "KO" },
    tradable: true,
    priceUsd: 61.25,
    kind: "buyable",
    ownedBy: null,
    attribution: "Data by CoinGecko API",
  });
  assert.deepEqual(calls.brand, ["coca-cola"]);
});

test("handleDetect matches by parent company or brand when the ticker is unknown", async () => {
  const { deps } = handleDeps({ ...KO, ticker: null, parentCompany: "Starbucks Corporation", brand: "Starbucks" });
  assert.equal((await handleDetect(body(PNG), deps)).match?.id, "starbucks");
  const byBrand = handleDeps({ ...KO, ticker: "ZZZZ", parentCompany: null, brand: "Nike" });
  assert.equal((await handleDetect(body(PNG), byBrand.deps)).match?.id, "nike");
});

test("handleDetect gives no match and no brand call for an unknown brand", async () => {
  const { calls, deps } = handleDeps({ ...KO, ticker: null, parentCompany: "Unknown Soda Works", brand: "Fizzo" });
  const res = await handleDetect(body(PNG), deps);
  assert.deepEqual([res.match, res.tradable, res.priceUsd], [null, null, null]);
  assert.deepEqual(calls.brand, []);
});

test("handleDetect keeps the match with unknown price and tradable when getBrand fails, and logs one fixed line", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { deps } = handleDeps(KO, async () => {
    throw new Error("CoinGecko down SECRET-UPSTREAM");
  });
  const res = await handleDetect(body(PNG), deps);
  assert.deepEqual(res.match, { id: "coca-cola", name: "Coca-Cola", symbol: "KO" });
  assert.equal(res.tradable, null);
  assert.equal(res.priceUsd, null);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["detect: brand lookup failed"]]);
});

test("handleDetect picks the four result kinds", async () => {
  const kindOf = async (detection: Detection, tradable: boolean | Error = true) => {
    const brand = async () => {
      if (tradable instanceof Error) throw tradable;
      return { tradable, usd: 61.25 };
    };
    return (await handleDetect(body(PNG), handleDeps(detection, brand).deps)).kind;
  };
  assert.equal(await kindOf({ ...KO, brand: "Coke" }), "buyable");
  assert.equal(await kindOf({ ...KO, brand: "Coke" }, false), "not-buyable");
  assert.equal(await kindOf({ ...KO, brand: "Coke" }, new Error("lookup down")), "not-buyable");
  assert.equal(await kindOf({ ...KO, brand: null }), "buyable");
  assert.equal(await kindOf({ ...EMPTY, brand: "Local Bakery", confidence: 0.9 }), "no-stock");
  assert.equal(await kindOf(EMPTY), "unknown");
});

test("ownerOf names the parent company only when it differs from the brand", () => {
  assert.equal(ownerOf("Instagram", "Meta"), "Meta");
  assert.equal(ownerOf("Apple", "Apple Inc."), null);
  assert.equal(ownerOf("Coca-Cola", "The Coca-Cola Company"), null);
  assert.equal(ownerOf("McDonald's", "McDonald’s Corporation"), null);
  assert.equal(ownerOf("Coke", null), null);
  assert.equal(ownerOf(null, "Meta"), null);
});

test("handleDetect sends the owner of a brand that another company owns", async () => {
  const { deps } = handleDeps({ ...KO, ticker: "META", brand: "Instagram", parentCompany: "Meta Platforms" });
  const res = await handleDetect(body(PNG), deps);
  assert.equal(res.ownedBy, "Meta Platforms");
  assert.equal(res.kind, "buyable");
});

function detectRequest(payload: string, forwardedFor: string): Request {
  return new Request("http://localhost/api/detect", { method: "POST", headers: { "x-forwarded-for": forwardedFor }, body: payload });
}

test("POST /api/detect rate limits one address to 60 calls a minute", async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 60; i++) statuses.push((await POST(detectRequest("{}", `198.51.100.${i}, 203.0.113.7`))).status);
  assert.deepEqual(statuses, Array(60).fill(400));
  const limited = await POST(detectRequest("{}", "198.51.100.99, 203.0.113.7"));
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.code, "RATE_LIMITED");
  assert.equal((await POST(detectRequest("{}", "203.0.113.8"))).status, 400);
});

test("POST /api/detect allows one address 200 calls a day", async (t) => {
  clearRateLimits();
  t.after(() => clearRateLimits());
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 9) });
  const statuses: number[] = [];
  for (let minute = 0; minute < 4; minute++) {
    for (let i = 0; i < 50; i++) statuses.push((await POST(detectRequest("{}", "203.0.113.20"))).status);
    t.mock.timers.tick(60_000);
  }
  assert.deepEqual(statuses, Array(200).fill(400));
  const limited = await POST(detectRequest("{}", "203.0.113.20"));
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.code, "RATE_LIMITED");
  assert.equal((await POST(detectRequest("{}", "203.0.113.21"))).status, 400);
  t.mock.timers.tick(86_400_000);
  assert.equal((await POST(detectRequest("{}", "203.0.113.20"))).status, 400);
});

test("POST /api/detect refuses a body over the detect limit", async () => {
  assert.equal(DETECT_BODY_BYTES, 2_100_000);
  const tooLarge = await POST(detectRequest("x".repeat(DETECT_BODY_BYTES + 1), "203.0.113.9"));
  assert.equal(tooLarge.status, 400);
  assert.deepEqual(await tooLarge.json(), { error: { code: "INVALID_INPUT", message: "Body is too large" } });
  const tooLong = await POST(detectRequest(JSON.stringify(body(PNG + "A".repeat(2_000_004 - PNG.length))), "203.0.113.9"));
  assert.equal(tooLong.status, 400);
  assert.equal((await tooLong.json()).error.code, "INVALID_INPUT");
});
