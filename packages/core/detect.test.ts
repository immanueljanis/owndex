import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { clearCache } from "./cache.ts";
import { clearRateLimits } from "./rate-limit.ts";
import { loadRwaList, type RwaEntry } from "./rwa.ts";
import { DETECT_BODY_BYTES, detectBrand, handleDetect, ownerOf, type DetectedBrand, type Detection } from "./detect.ts";
import { POST } from "../../apps/api/routes/detect.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000000d", "hex").toString("base64");
const JPEG = Buffer.from("ffd8ffe000104a4649460001", "hex").toString("base64");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from("24000000", "hex"), Buffer.from("WEBPVP8 ")]).toString("base64");
const KO_ANSWER = {
  brand: "Coca-Cola",
  parentCompany: "The Coca-Cola Company",
  ticker: "KO",
  product: "Coca-Cola can",
  via: "logo" as const,
  item: "330 ml can of Coca-Cola",
  itemPriceUsd: 1.5,
  confidence: 0.9,
  box: { x: 0.1, y: 0.2, width: 0.3, height: 0.5 },
};
const AAPL_ANSWER = {
  brand: "Apple",
  parentCompany: "Apple Inc.",
  ticker: "AAPL",
  product: "iPhone",
  via: "product" as const,
  item: "iPhone",
  itemPriceUsd: null,
  confidence: 0.6,
  box: { x: 0.6, y: 0.1, width: 0.25, height: 0.25 },
};
const EMPTY: Detection = {
  brand: null,
  parentCompany: null,
  ticker: null,
  product: null,
  via: null,
  item: null,
  itemPriceUsd: null,
  confidence: 0,
  box: null,
};
const KO: Detection = KO_ANSWER;
const AAPL: Detection = AAPL_ANSWER;
const rwaList = readFileSync(new URL("./__fixtures__/rwas-list.json", import.meta.url), "utf8");
const saved = {
  COINGECKO_API_KEY: process.env.COINGECKO_API_KEY,
  AI_API_KEY: process.env.AI_API_KEY,
  DETECT_MODEL: process.env.DETECT_MODEL,
  AI_DAILY_CAP: process.env.AI_DAILY_CAP,
  AI_BASE_URL: process.env.AI_BASE_URL,
  ANTHROPIC_LOG: process.env.ANTHROPIC_LOG,
};

beforeEach(() => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  delete process.env.AI_API_KEY;
  delete process.env.DETECT_MODEL;
  delete process.env.AI_DAILY_CAP;
  delete process.env.AI_BASE_URL;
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
    model: "deepseek-flash",
    content,
    stop_reason: stopReason,
    stop_details: stopReason === "refusal" ? { type: "refusal", category: null, explanation: null } : null,
    usage: { input_tokens: 10, output_tokens: 10 },
  };
}

function report(input: unknown, name = "report_detection") {
  return { type: "tool_use", id: "toolu_1", name, input };
}

/**
 * A forced tool answer: a text block, then the `report_detection` call with `{ brands: items }` as its input.
 */
function answerList(items: unknown[]) {
  return message("tool_use", [{ type: "text", text: "The photo shows a can." }, report({ brands: items })]);
}

/** A forced tool answer with one item in its `brands` list. */
function answer(value: unknown) {
  return answerList([value]);
}

function fakeClient(reply: unknown | (() => Promise<unknown>)) {
  const calls: any[] = [];
  const client = {
    messages: {
      create: async (params: unknown) => {
        calls.push(params);
        return typeof reply === "function" ? (reply as () => Promise<unknown>)() : reply;
      },
    },
  };
  return { client: client as never, calls };
}

const PNG_IMAGE = { base64: PNG, mediaType: "image/png" } as const;

test("detectBrand forces the report_detection tool and returns its list", async () => {
  const { client, calls } = fakeClient(answerList([KO_ANSWER, AAPL_ANSWER]));
  assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [KO, AAPL]);
  assert.equal(calls.length, 1);
  const params = calls[0];
  assert.equal(params.model, "deepseek-flash");
  assert.equal(params.max_tokens, 4096);
  assert.ok(!("betas" in params));
  assert.ok(!("fallbacks" in params));
  assert.deepEqual(params.output_config, { effort: "low" });
  assert.deepEqual(params.thinking, { type: "disabled" });
  assert.deepEqual(params.tool_choice, { type: "tool", name: "report_detection" });
  assert.equal(params.tools.length, 1);
  const [tool] = params.tools;
  assert.deepEqual(Object.keys(tool).sort(), ["description", "input_schema", "name"]);
  assert.equal(tool.name, "report_detection");
  assert.equal(tool.input_schema.type, "object");
  assert.deepEqual(tool.input_schema.required, ["brands"]);
  assert.deepEqual(Object.keys(tool.input_schema.properties), ["brands"]);
  assert.equal(tool.input_schema.additionalProperties, false);
  const { brands } = tool.input_schema.properties;
  assert.equal(brands.type, "array");
  assert.equal(brands.maxItems, 3);
  const fields = ["product", "via", "brand", "parentCompany", "ticker", "item", "itemPriceUsd", "confidence", "box"];
  assert.deepEqual(brands.items.required, fields);
  assert.deepEqual(Object.keys(brands.items.properties), fields);
  assert.equal(brands.items.additionalProperties, false);
  assert.deepEqual(brands.items.properties.box.anyOf[0].required, ["x", "y", "width", "height"]);
  assert.deepEqual(brands.items.properties.via.anyOf[0].enum, ["logo", "product", "text"]);
  assert.match(params.system, /^You identify the brands of consumer products in a photo/);
  assert.match(params.system, /When no logo shows, name the brand from the product\. For example an iPhone or AirPods mean Apple/);
  assert.match(params.system, /when only the product shape gives the brand, give a lower confidence/);
  assert.deepEqual(params.messages[0].content[0], { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } });
  assert.deepEqual(params.messages[0].content[1], { type: "text", text: "Which brands does this photo show?" });
});

test("detectBrand uses DETECT_MODEL, and a model in deps wins over it", async () => {
  process.env.DETECT_MODEL = "test-vision-model";
  const { client, calls } = fakeClient(answer(KO_ANSWER));
  await detectBrand(PNG_IMAGE, { client });
  await detectBrand(PNG_IMAGE, { client, model: "deepseek-flash" });
  assert.deepEqual(calls.map((c) => c.model), ["test-vision-model", "deepseek-flash"]);
});

test("detectBrand returns an empty list on a refusal", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { client } = fakeClient(message("refusal", []));
  assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), []);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["detect: no usable answer, stop_reason refusal"]]);
});

test("detectBrand returns an empty list and logs only the stop reason for an answer it cannot use", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const secret = "SECRET-PHOTO-TEXT";
  const brands = [{ ...KO_ANSWER, brand: secret }];
  const replies = [
    message("end_turn", [{ type: "text", text: `not json ${secret}` }]),
    message("end_turn", []),
    message("max_tokens", [report({ brands })]),
    message("refusal", [report({ brands })]),
    message("end_turn", [{ type: "text", text: JSON.stringify({ brands }) }]),
    message("tool_use", [{ type: "text", text: JSON.stringify({ brands }) }]),
    message("tool_use", []),
    message("tool_use", [report({ brands }, "other_tool")]),
  ];
  for (const reply of replies) {
    const { client } = fakeClient(reply);
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [], JSON.stringify(reply));
  }
  assert.equal(log.mock.calls[2].arguments[0], "detect: no usable answer, stop_reason max_tokens");
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), replies.map((r) => [`detect: no usable answer, stop_reason ${r.stop_reason}`]));
  for (const call of log.mock.calls) assert.doesNotMatch(JSON.stringify(call.arguments), new RegExp(secret));
});

test("detectBrand reads a report_detection block whatever the stop reason, except refusal and max_tokens", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  for (const stop of ["tool_use", "end_turn", "stop_sequence", "pause_turn"]) {
    const { client } = fakeClient(message(stop, [{ type: "text", text: "A can." }, report({ brands: [KO_ANSWER] })]));
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [KO], stop);
  }
  assert.equal(log.mock.callCount(), 0);
});

test("detectBrand refuses an item that is not an object or has no finite confidence, and logs the reason only", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const secret = "SECRET-PHOTO-TEXT";
  const cases: Array<[unknown, string]> = [
    [{ ...KO_ANSWER, confidence: "high", brand: secret }, "confidence is not a finite number"],
    [{ ...KO_ANSWER, confidence: null, brand: secret }, "confidence is not a finite number"],
    [{ ...KO_ANSWER, confidence: " ", brand: secret }, "confidence is not a finite number"],
    [{ ...KO_ANSWER, confidence: Infinity, brand: secret }, "confidence is not a finite number"],
    [{ ...KO_ANSWER, confidence: [0.9], brand: secret }, "confidence is not a finite number"],
    [[secret], "item is not an object"],
    [null, "item is not an object"],
    [secret, "item is not an object"],
    [JSON.stringify({ ...KO_ANSWER, brand: secret }), "item is not an object"],
  ];
  for (const [input] of cases) {
    const { client } = fakeClient(answer(input));
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [], JSON.stringify(input));
  }
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), cases.map(([, reason]) => [`detect: answer refused, ${reason}`]));
  for (const call of log.mock.calls) assert.doesNotMatch(JSON.stringify(call.arguments), new RegExp(secret));
});

test("detectBrand refuses an input that is not an object or has no brands list, and logs the reason only", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const secret = "SECRET-PHOTO-TEXT";
  const cases: Array<[unknown, string]> = [
    [secret, "input is not an object"],
    [null, "input is not an object"],
    [[{ ...KO_ANSWER, brand: secret }], "input is not an object"],
    [{ ...KO_ANSWER, brand: secret }, "brands is not a list"],
    [{ brands: { ...KO_ANSWER, brand: secret } }, "brands is not a list"],
    [{ brands: JSON.stringify([{ ...KO_ANSWER, brand: secret }]) }, "brands is not a list"],
  ];
  for (const [input] of cases) {
    const { client } = fakeClient(message("tool_use", [report(input)]));
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [], JSON.stringify(input));
  }
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), cases.map(([, reason]) => [`detect: answer refused, ${reason}`]));
  for (const call of log.mock.calls) assert.doesNotMatch(JSON.stringify(call.arguments), new RegExp(secret));
});

test("detectBrand keeps an item without a box, with box null", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { box: _box, ...noBox } = KO_ANSWER;
  for (const item of [noBox, { ...KO_ANSWER, box: null }]) {
    const { client } = fakeClient(answer(item));
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [{ ...KO, box: null }], JSON.stringify(item));
  }
  assert.equal(log.mock.callCount(), 0);
});

test("detectBrand reads product and via field by field: bad text and an unknown via become null", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { product: _product, ...noProduct } = AAPL_ANSWER;
  const { via: _via, ...noVia } = AAPL_ANSWER;
  const cases: Array<[unknown, Partial<Detection>]> = [
    [noProduct, { product: null }],
    [{ ...AAPL_ANSWER, product: 5 }, { product: null }],
    [{ ...AAPL_ANSWER, product: ["iPhone"] }, { product: null }],
    [{ ...AAPL_ANSWER, product: " ​ " }, { product: null }],
    [{ ...AAPL_ANSWER, product: `  i​Phone\n${"x".repeat(120)}` }, { product: `iPhone ${"x".repeat(93)}` }],
    [noVia, { via: null }],
    [{ ...AAPL_ANSWER, via: null }, { via: null }],
    [{ ...AAPL_ANSWER, via: "shape" }, { via: null }],
    [{ ...AAPL_ANSWER, via: "logo or product" }, { via: null }],
    [{ ...AAPL_ANSWER, via: 1 }, { via: null }],
    [{ ...AAPL_ANSWER, via: ["product"] }, { via: null }],
    [{ ...AAPL_ANSWER, via: " Product " }, { via: "product" }],
    [{ ...AAPL_ANSWER, via: "TEXT" }, { via: "text" }],
    [{ ...AAPL_ANSWER, via: "logo" }, { via: "logo" }],
  ];
  for (const [input, change] of cases) {
    const { client } = fakeClient(answer(input));
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [{ ...AAPL, ...change }], JSON.stringify(input));
  }
  const productOnly = { ...EMPTY, product: "iPhone", via: "product", confidence: 0.4 };
  const { client } = fakeClient(answer(productOnly));
  assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [], "a product without a brand names no brand");
  assert.equal(log.mock.callCount(), 0);
});

test("detectBrand turns a box that does not parse or lies outside 0..1 into null, and keeps the item", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const bad: unknown[] = [
    "0.1,0.2,0.3,0.5",
    [0.1, 0.2, 0.3, 0.5],
    { x: 0.1, y: 0.2, width: 0.3 },
    { x: "0.1", y: 0.2, width: 0.3, height: 0.5 },
    { x: NaN, y: 0.2, width: 0.3, height: 0.5 },
    { x: 0.1, y: Infinity, width: 0.3, height: 0.5 },
    { x: -0.01, y: 0.2, width: 0.3, height: 0.5 },
    { x: 0.1, y: -0.2, width: 0.3, height: 0.5 },
    { x: 0.1, y: 0.2, width: 0, height: 0.5 },
    { x: 0.1, y: 0.2, width: 0.3, height: -0.5 },
    { x: 0.8, y: 0.2, width: 0.3, height: 0.5 },
    { x: 0.1, y: 0.6, width: 0.3, height: 0.5 },
    { x: 120, y: 200, width: 300, height: 500 },
  ];
  for (const box of bad) {
    const { client } = fakeClient(answer({ ...KO_ANSWER, box }));
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [{ ...KO, box: null }], JSON.stringify(box));
  }
  const edge = { x: 0, y: 0, width: 1, height: 1 };
  const { client } = fakeClient(answer({ ...KO_ANSWER, box: { ...edge, extra: "ignored" } }));
  assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [{ ...KO, box: edge }]);
  assert.equal(log.mock.callCount(), 0);
});

test("detectBrand keeps the first 3 brands in the order of the model", async () => {
  const items = ["Coca-Cola", "Apple", "Nike", "Starbucks", "Tesla"].map((brand) => ({ ...KO_ANSWER, brand }));
  const { client } = fakeClient(answerList(items));
  assert.deepEqual((await detectBrand(PNG_IMAGE, { client })).map((d) => d.brand), ["Coca-Cola", "Apple", "Nike"]);
});

test("detectBrand keeps one item per brand, the first one, before it counts to 3", async () => {
  const items = [
    { ...KO_ANSWER, box: null },
    { ...KO_ANSWER, brand: "coca cola", confidence: 1 },
    AAPL_ANSWER,
    { ...KO_ANSWER, brand: " COCA-COLA​ " },
    { ...AAPL_ANSWER, brand: null, parentCompany: "Apple" },
    { ...KO_ANSWER, brand: "Nike", ticker: "NKE" },
  ];
  const { client } = fakeClient(answerList(items));
  assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [{ ...KO, box: null }, AAPL, { ...KO, brand: "Nike", ticker: "NKE" }]);
});

test("detectBrand skips refused items and items without a brand, and keeps the rest", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const items = [null, { ...KO_ANSWER, brand: null, parentCompany: null, ticker: null }, { ...KO_ANSWER, confidence: "high" }, AAPL_ANSWER];
  const { client } = fakeClient(answerList(items));
  assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [AAPL]);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["detect: answer refused, item is not an object"], ["detect: answer refused, confidence is not a finite number"]]);
});

test("detectBrand turns a missing or wrongly typed field into null, field by field, and reads a numeric confidence string", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const drop = (field: keyof typeof KO_ANSWER) => Object.fromEntries(Object.entries(KO_ANSWER).filter(([key]) => key !== field));
  const cases: Array<[unknown, Partial<Detection>]> = [
    [drop("brand"), { brand: null }],
    [drop("parentCompany"), { parentCompany: null }],
    [drop("ticker"), { ticker: null }],
    [drop("item"), { item: null }],
    [drop("itemPriceUsd"), { itemPriceUsd: null }],
    [{ ...KO_ANSWER, ticker: 5 }, { ticker: null }],
    [{ ...KO_ANSWER, brand: { name: "Coca-Cola" } }, { brand: null }],
    [{ ...KO_ANSWER, item: ["can"], parentCompany: true }, { item: null, parentCompany: null }],
    [{ ...KO_ANSWER, itemPriceUsd: "1.50" }, { itemPriceUsd: null }],
    [{ ...KO_ANSWER, brand: null, parentCompany: null }, { brand: null, parentCompany: null }],
    [{ ...KO_ANSWER, confidence: "0.75" }, { confidence: 0.75 }],
    [{ ...KO_ANSWER, confidence: " 1e-1 " }, { confidence: 0.1 }],
  ];
  for (const [input, change] of cases) {
    const { client } = fakeClient(answer(input));
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [{ ...KO, ...change }], JSON.stringify(input));
  }
  assert.equal(log.mock.callCount(), 0);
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
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [{ ...KO, ...change }], JSON.stringify(change));
  }
});

test("detectBrand removes invisible and line break characters and cuts text by code points", async () => {
  const cut = `${"x".repeat(99)}\u{1F600}`;
  const { client } = fakeClient(
    answer({ ...KO_ANSWER, brand: "\u202eCoca\u200b-Cola\u2028", parentCompany: "\u200e\u2029\u0000", item: `${cut}tail`, ticker: "K\u2066O\u00ad" }),
  );
  const [detection] = await detectBrand(PNG_IMAGE, { client });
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

test("detectBrand maps a 200 answer with an error body to UPSTREAM_ERROR and logs status 200", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { client } = fakeClient({ type: "error", error: { type: "overloaded_error", message: "generation failed SECRET" }, usage: { input_tokens: 10, output_tokens: 0 } });
  await assert.rejects(detectBrand(PNG_IMAGE, { client }), { code: "UPSTREAM_ERROR", message: "Brand detection request failed" });
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["detect: request failed, status 200"]]);
});

test("detectBrand without AI_API_KEY throws CONFIG_MISSING before any request", async () => {
  await assert.rejects(detectBrand(PNG_IMAGE), { code: "CONFIG_MISSING" });
});

/**
 * Starts a local HTTP server in place of the DeepSeek API and points the real SDK client at it through AI_BASE_URL.
 * Every request gets a 500 that allows a fast retry (`retry-after-ms: 1`), so a client that retries shows it in `requests`.
 * `last` gives the path and the JSON body of the last request.
 * No request leaves the machine, and no model call is billed.
 */
async function fakeApi(t: { after(fn: () => void): void }) {
  let count = 0;
  let last: { url?: string; body: any } = { body: null };
  const server = createServer((req, res) => {
    count++;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      last = { url: req.url, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
      res.writeHead(500, { "content-type": "application/json", "retry-after-ms": "1" });
      res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "fake upstream" } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  process.env.AI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.AI_API_KEY = "test-ai-key";
  return { requests: () => count, last: () => last };
}

test("detectBrand makes one attempt per call, so one ai budget unit pays for one model request", async (t) => {
  t.mock.method(console, "error", () => {});
  const api = await fakeApi(t);
  await assert.rejects(detectBrand(PNG_IMAGE), { code: "UPSTREAM_ERROR" });
  assert.equal(api.requests(), 1);
});

test("detectBrand sends the forced tool without a type field through the real SDK client", async (t) => {
  t.mock.method(console, "error", () => {});
  const api = await fakeApi(t);
  await assert.rejects(detectBrand(PNG_IMAGE), { code: "UPSTREAM_ERROR" });
  const { url, body } = api.last();
  assert.match(url ?? "", /^\/v1\/messages/);
  assert.equal(body.model, "deepseek-flash");
  assert.deepEqual(body.thinking, { type: "disabled" });
  assert.deepEqual(body.output_config, { effort: "low" });
  assert.deepEqual(body.tool_choice, { type: "tool", name: "report_detection" });
  assert.deepEqual(Object.keys(body.tools[0]).sort(), ["description", "input_schema", "name"]);
  assert.equal(body.tools[0].input_schema.properties.brands.items.properties.box.anyOf.length, 2);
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

/**
 * Fakes for handleDetect. `detections` is what the fake `detect` gives: one detection stands for a list of one.
 * It also sets a placeholder AI_API_KEY, because handleDetect checks the key before the budget; the fake `detect`
 * never sends a request, and beforeEach removes the key again.
 */
function handleDeps(
  detections: Detection | Detection[],
  brand: (id: string) => Promise<{ tradable: boolean; usd: number | null }> = async () => ({ tradable: true, usd: 61.25 }),
  list: () => Promise<RwaEntry[]> = () => loadRwaList({ fetch: async () => new Response(rwaList) }),
) {
  process.env.AI_API_KEY = "test-ai-key";
  const calls = { detect: 0, list: 0, brand: [] as string[] };
  const deps = {
    detect: async () => {
      calls.detect++;
      return Array.isArray(detections) ? detections : [detections];
    },
    loadRwaList: async () => {
      calls.list++;
      return list();
    },
    getBrand: async (id: string) => {
      calls.brand.push(id);
      const { tradable, usd } = await brand(id);
      return { tradable, price: { usd, change24hPct: null, change7dPct: null, change1yPct: null } };
    },
  };
  return { calls, deps };
}

function body(base64: string, mediaType = "image/png"): unknown {
  return { image: { base64, mediaType } };
}

/** The detect body for one brand: the brand at the top level and as the only item of `brands`. */
function oneBrand(brand: DetectedBrand) {
  return { ...brand, brands: [brand], attribution: "Data by CoinGecko API" };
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

test("handleDetect spends the ai budget after validation and before the model call", async () => {
  process.env.AI_DAILY_CAP = "1";
  const { calls, deps } = handleDeps(KO);
  await assert.rejects(handleDetect(body(PNG, "image/gif"), deps), { code: "INVALID_INPUT" });
  await handleDetect(body(PNG), deps);
  await assert.rejects(handleDetect(body(PNG), deps), { code: "BUSY" });
  assert.equal(calls.detect, 1);
});

test("detectBrand gives an empty list and logs nothing for an answer without a brand, parent company or ticker", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const inputs = [EMPTY, { ...KO_ANSWER, brand: null, parentCompany: " \n", ticker: 5, item: "Cup" }, { item: "Cup", itemPriceUsd: 2, confidence: 0.9 }];
  for (const input of inputs) {
    const { client } = fakeClient(answer(input));
    assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), [], JSON.stringify(input));
  }
  const { client } = fakeClient(answerList([]));
  assert.deepEqual(await detectBrand(PNG_IMAGE, { client }), []);
  assert.equal(log.mock.callCount(), 0);
});

test("handleDetect with an AI_BASE_URL that is not https throws CONFIG_MISSING and spends no budget", async (t) => {
  t.after(() => delete process.env.AI_BASE_URL);
  process.env.AI_DAILY_CAP = "1";
  const { calls, deps } = handleDeps(KO);
  process.env.AI_BASE_URL = "http://api.example.com/anthropic";
  await assert.rejects(handleDetect(body(PNG), deps), { code: "CONFIG_MISSING" });
  await assert.rejects(handleDetect(body(PNG), deps), { code: "CONFIG_MISSING" });
  assert.equal(calls.detect, 0);
  delete process.env.AI_BASE_URL;
  assert.equal((await handleDetect(body(PNG), deps)).ticker, "KO");
  await assert.rejects(handleDetect(body(PNG), deps), { code: "BUSY" });
});

test("handleDetect without AI_API_KEY throws CONFIG_MISSING and spends no budget", async () => {
  process.env.AI_DAILY_CAP = "1";
  const { calls, deps } = handleDeps(KO);
  delete process.env.AI_API_KEY;
  await assert.rejects(handleDetect(body(PNG), deps), { code: "CONFIG_MISSING" });
  await assert.rejects(handleDetect(body(PNG), deps), { code: "CONFIG_MISSING" });
  assert.equal(calls.detect, 0);
  process.env.AI_API_KEY = "test-ai-key";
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
    assert.deepEqual(
      await handleDetect(body(PNG), deps),
      oneBrand({
        ...KO,
        match: null,
        tradable: null,
        priceUsd: null,
        kind: "no-stock",
        ownedBy: null,
      }),
    );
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
  assert.deepEqual(
    await handleDetect(body(PNG), deps),
    oneBrand({
      ...KO,
      confidence: 0.49,
      match: null,
      tradable: null,
      priceUsd: null,
      kind: "no-stock",
      ownedBy: null,
    }),
  );
  assert.equal(calls.list, 0);
  assert.deepEqual(calls.brand, []);
});

test("handleDetect matches Coca-Cola with price and tradable", async () => {
  const { calls, deps } = handleDeps({ ...KO, confidence: 0.5 });
  assert.deepEqual(
    await handleDetect(body(PNG), deps),
    oneBrand({
      ...KO,
      confidence: 0.5,
      match: { id: "coca-cola", name: "Coca-Cola", symbol: "KO" },
      tradable: true,
      priceUsd: 61.25,
      kind: "buyable",
      ownedBy: null,
    }),
  );
  assert.deepEqual(calls.brand, ["coca-cola"]);
});

test("handleDetect matches each brand of the list and repeats the first one at the top level", async () => {
  const fizzo = { ...KO, ticker: null, parentCompany: "Unknown Soda Works", brand: "Fizzo", box: null };
  const { calls, deps } = handleDeps([KO, AAPL, fizzo], async (id) => ({ tradable: id === "coca-cola", usd: id === "coca-cola" ? 61.25 : 190 }));
  const res = await handleDetect(body(PNG), deps);
  const ko: DetectedBrand = { ...KO, match: { id: "coca-cola", name: "Coca-Cola", symbol: "KO" }, tradable: true, priceUsd: 61.25, kind: "buyable", ownedBy: null };
  assert.deepEqual(res.brands, [
    ko,
    { ...AAPL, match: { id: "apple", name: "Apple", symbol: "AAPL" }, tradable: false, priceUsd: 190, kind: "not-buyable", ownedBy: null },
    { ...fizzo, match: null, tradable: null, priceUsd: null, kind: "no-stock", ownedBy: "Unknown Soda Works" },
  ]);
  assert.deepEqual(res, { ...ko, brands: res.brands, attribution: "Data by CoinGecko API" });
  assert.equal(calls.detect, 1);
  assert.deepEqual(calls.brand.sort(), ["apple", "coca-cola"]);
});

test("handleDetect answers an empty list with the empty detection, kind unknown and no lookup", async () => {
  const { calls, deps } = handleDeps([]);
  assert.deepEqual(await handleDetect(body(PNG), deps), {
    ...EMPTY,
    match: null,
    tradable: null,
    priceUsd: null,
    kind: "unknown",
    ownedBy: null,
    brands: [],
    attribution: "Data by CoinGecko API",
  });
  assert.equal(calls.list, 0);
  assert.deepEqual(calls.brand, []);
});

test("handleDetect spends one ai budget unit per request, whatever the number of brands", async () => {
  process.env.AI_DAILY_CAP = "1";
  const { calls, deps } = handleDeps([KO, AAPL, { ...KO, brand: "Nike", ticker: "NKE", parentCompany: "Nike, Inc." }]);
  assert.equal((await handleDetect(body(PNG), deps)).brands.length, 3);
  await assert.rejects(handleDetect(body(PNG), deps), { code: "BUSY" });
  assert.equal(calls.detect, 1);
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
  const kindOf = async (detections: Detection | Detection[], tradable: boolean | Error = true) => {
    const brand = async () => {
      if (tradable instanceof Error) throw tradable;
      return { tradable, usd: 61.25 };
    };
    return (await handleDetect(body(PNG), handleDeps(detections, brand).deps)).kind;
  };
  assert.equal(await kindOf({ ...KO, brand: "Coke" }), "buyable");
  assert.equal(await kindOf({ ...KO, brand: "Coke" }, false), "not-buyable");
  assert.equal(await kindOf({ ...KO, brand: "Coke" }, new Error("lookup down")), "not-buyable");
  assert.equal(await kindOf({ ...KO, brand: null }), "buyable");
  assert.equal(await kindOf({ ...EMPTY, brand: "Local Bakery", confidence: 0.9 }), "no-stock");
  assert.equal(await kindOf([]), "unknown");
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
