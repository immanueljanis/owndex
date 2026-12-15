import { after, beforeEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { AppError } from "./http.ts";
import { clearCache } from "./cache.ts";
import { clearNewsImages, getNewsImage } from "./news-image.ts";
import { clearRateLimits, enforceBudget } from "./rate-limit.ts";
import type { MintInfo } from "./mint-index.ts";
import { loadRwaList, type RwaEntry } from "./rwa.ts";
import { getNews } from "./news.ts";
import { GET } from "../../apps/api/routes/news.ts";

const DAY_MS = 86_400_000;
const LIST: RwaEntry[] = [
  { id: "coca-cola", symbol: "KO", name: "Coca-Cola", assetType: "stock" },
  { id: "starbucks", symbol: "SBUX", name: "Starbucks", assetType: "stock" },
  { id: "nvidia", symbol: "NVDA", name: "NVIDIA", assetType: "stock" },
];
const ATTRIBUTION = "Data by CoinGecko API";

function fixtureText(name: string): string {
  return readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");
}

const rwaList = fixtureText("rwas-list.json");

/**
 * A mint index with one entry per pair of RWA id and coin id, as `loadMintIndex` returns it.
 */
function mintIndex(pairs: Array<[string | null, string]>): Map<string, MintInfo> {
  return new Map(
    pairs.map(([rwaId, coinId], i) => [`mint${i}`, { mint: `mint${i}`, coinId, symbol: "X", name: coinId, issuerId: "x", issuerName: "X", rwaId }]),
  );
}

const INDEX = mintIndex([
  ["coca-cola", "coca-cola-xstock"],
  ["starbucks", "starbucks-xstock"],
  ["nvidia", "nvidia-xstock"],
]);

/**
 * A fake `cgGet` for `/insights` and `/news`. `replies` maps "<path> <coin_id>" to a body or an error to throw;
 * any other call gets an empty list. `calls` records each "<path> <coin_id>".
 */
function fakeCg(replies: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const cgGet = async (path: string, params: Record<string, string>) => {
    const key = `${path} ${params.coin_id}`;
    calls.push(key);
    const reply = replies[key] ?? [];
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { cgGet, calls };
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

/** The UTC date of `days` ago as YYYY-MM-DD, the form that `report_news` asks for. */
function day(days: number): string {
  return daysAgo(days).slice(0, 10);
}

/** The ISO time that a web item gets for the date `day(days)`: midnight UTC of that day. */
function dayIso(days: number): string {
  return `${day(days)}T00:00:00.000Z`;
}

function insight(title: string, days: number, description = `What ${title} means.`) {
  return { title, description, related_coin_ids: ["coca-cola-xstock"], posted_at: daysAgo(days) };
}

function cgNews(title: string, url: string, days: number, sourceName = "Tree News") {
  return { title, url, image: "https://assets.coingecko.com/a.png", author: "a", posted_at: daysAgo(days), type: "news", source_name: sourceName, related_coin_ids: ["coca-cola-xstock"] };
}
const saved = {
  COINGECKO_API_KEY: process.env.COINGECKO_API_KEY,
  AI_API_KEY: process.env.AI_API_KEY,
  NEWS_MODEL: process.env.NEWS_MODEL,
  NEWS_DAILY_CAP: process.env.NEWS_DAILY_CAP,
  AI_DAILY_CAP: process.env.AI_DAILY_CAP,
  AI_BASE_URL: process.env.AI_BASE_URL,
};

beforeEach(() => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  process.env.AI_API_KEY = "test-ai-key";
  delete process.env.NEWS_MODEL;
  delete process.env.NEWS_DAILY_CAP;
  delete process.env.AI_DAILY_CAP;
  delete process.env.AI_BASE_URL;
  clearCache();
  clearRateLimits();
});

after(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  clearCache();
  clearRateLimits();
});

function message(stopReason: string, content: unknown[]) {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "deepseek-flash",
    container: null,
    content,
    stop_reason: stopReason,
    stop_details: stopReason === "refusal" ? { type: "refusal", category: null, explanation: null } : null,
    usage: { input_tokens: 10, output_tokens: 10 },
  };
}

function result(url: string, title = `Title of ${url}`, pageAge: string | null = null) {
  return { type: "web_search_result", url, title, page_age: pageAge, encrypted_content: "enc" };
}

/**
 * One web search as the API returns it: the server tool call, then its result block with `results`.
 */
function searched(id: string, results: unknown[]) {
  return [
    { type: "server_tool_use", id, name: "web_search", input: { query: "company news" } },
    { type: "web_search_tool_result", tool_use_id: id, content: results },
  ];
}

function report(items: unknown[]) {
  return { type: "tool_use", id: "toolu_1", name: "report_news", input: { items } };
}

function answer(results: unknown[], items: unknown[]) {
  return message("tool_use", [...searched("srvtoolu_1", results), { type: "text", text: "Reporting the news." }, report(items)]);
}

function why(url: string) {
  return { url, publishedAt: day(2), whyItMatters: `Why ${url} matters.` };
}

/**
 * A fake SDK client. Call n gets `replies[n - 1]`, or the last reply when there are fewer replies than calls.
 * A reply that is a function is called, so a test can throw or wait.
 */
function fakeClient(...replies: unknown[]) {
  const calls: any[] = [];
  const client = {
    messages: {
      create: async (params: unknown) => {
        calls.push(params);
        const reply = replies[Math.min(calls.length, replies.length) - 1];
        return typeof reply === "function" ? (reply as () => Promise<unknown>)() : reply;
      },
    },
  };
  return { client: client as never, calls };
}

/**
 * The deps of `getNews` for a test: the fake client, the test RWA list and mint index, and a fake `cgGet` that by default
 * finds no CoinGecko item, so the model is asked for all 3 items.
 */
function deps(client: never, cg: ReturnType<typeof fakeCg>["cgGet"] = fakeCg().cgGet, index: Map<string, MintInfo> = INDEX) {
  return { client, loadRwaList: async () => LIST, loadMintIndex: async () => index, cgGet: cg, pageImage: async () => null };
}

const URLS = [1, 2, 3, 4, 5].map((n) => `https://www.reuters.com/business/coca-cola-${n}`);

test("getNews gives a web item the share image of its page and lets the image route serve it", async (t) => {
  t.mock.method(console, "error", () => {});
  clearNewsImages();
  const { client } = fakeClient(answer([result(URLS[0]), result(URLS[1])], [why(URLS[0]), why(URLS[1])]));
  const images: Record<string, string> = { [URLS[0]]: "https://cdn.reuters.com/a.jpg" };
  const answered = await getNews("coca-cola", { ...deps(client), pageImage: async (url: string) => images[url] ?? null });
  assert.deepEqual(answered.items.map((item) => item.image), ["https://cdn.reuters.com/a.jpg", null]);
  const jpeg = async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]), { headers: { "content-type": "image/jpeg" } });
  assert.equal((await getNewsImage("https://cdn.reuters.com/a.jpg", { fetch: jpeg })).type, "image/jpeg");
  await assert.rejects(getNewsImage("https://cdn.reuters.com/other.jpg", { fetch: jpeg }), { code: "INVALID_INPUT" });
  clearNewsImages();
});

test("getNews keeps at most 3 items", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { client, calls } = fakeClient(answer(URLS.map((url) => result(url)), URLS.map(why)));
  const cg = fakeCg();
  const answered = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: kept 3 of 5 reported items, report calls 1"]]);
  assert.deepEqual(answered, {
    items: [
      { title: `Title of ${URLS[0]}`, url: URLS[0], source: "reuters.com", publishedAt: dayIso(2), image: null, whyItMatters: `Why ${URLS[0]} matters.`, from: "web" },
      { title: `Title of ${URLS[1]}`, url: URLS[1], source: "reuters.com", publishedAt: dayIso(2), image: null, whyItMatters: `Why ${URLS[1]} matters.`, from: "web" },
      { title: `Title of ${URLS[2]}`, url: URLS[2], source: "reuters.com", publishedAt: dayIso(2), image: null, whyItMatters: `Why ${URLS[2]} matters.`, from: "web" },
    ],
  });
  assert.deepEqual(cg.calls.sort(), ["/insights coca-cola-xstock", "/news coca-cola-xstock"]);
  assert.match(JSON.stringify(calls[0].messages[0].content), /up to 3 news items/);
  assert.equal(calls.length, 1);
  const params = calls[0];
  assert.equal(params.model, "deepseek-flash");
  assert.ok(!("betas" in params));
  assert.ok(!("fallbacks" in params));
  assert.deepEqual(params.output_config, { effort: "low" });
  assert.deepEqual(params.thinking, { type: "disabled" });
  assert.ok(!("tool_choice" in params));
  assert.ok(!("container" in params));
  assert.deepEqual(params.tools[0], { type: "web_search_20250305", name: "web_search", max_uses: 3 });
  assert.equal(params.tools[1].name, "report_news");
  assert.deepEqual(Object.keys(params.tools[1]).sort(), ["description", "input_schema", "name"]);
  assert.ok(!("strict" in params.tools[1]));
  assert.equal(params.tools[1].input_schema.additionalProperties, false);
  assert.deepEqual(params.tools[1].input_schema.properties.items.items.required, ["url", "publishedAt", "whyItMatters"]);
  assert.match(params.system, /Use only pages written in English\./);
  assert.match(params.system, /Report the publication date of each page/);
  assert.match(JSON.stringify(params.messages[0].content), /news items in English from the last 30 days/);
  assert.equal(params.tools.length, 2);
  assert.equal(params.messages.length, 1);
  assert.equal(params.messages[0].role, "user");
  assert.match(JSON.stringify(params.messages[0].content), /Coca-Cola/);
  assert.match(JSON.stringify(params.messages[0].content), /KO/);
});

test("getNews answers from 3 CoinGecko items with no model call, no key and no budget, and caches them 6 hours", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 14) });
  const log = t.mock.method(console, "error", () => {});
  delete process.env.AI_API_KEY;
  process.env.NEWS_DAILY_CAP = "1";
  process.env.AI_DAILY_CAP = "1";
  const cg = fakeCg({
    "/insights coca-cola-xstock": [insight("Insight one", 1), insight("Insight two", 2)],
    "/news coca-cola-xstock": [cgNews("News one", "https://www.kucoin.com/a", 3)],
  });
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  const answered = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(answered, {
    items: [
      { title: "Insight one", url: null, source: "CoinGecko", publishedAt: daysAgo(1), image: null, whyItMatters: "What Insight one means.", from: "coingecko" },
      { title: "Insight two", url: null, source: "CoinGecko", publishedAt: daysAgo(2), image: null, whyItMatters: "What Insight two means.", from: "coingecko" },
      { title: "News one", url: "https://www.kucoin.com/a", source: "Tree News", publishedAt: daysAgo(3), image: "https://assets.coingecko.com/a.png", whyItMatters: null, from: "coingecko" },
    ],
    attribution: ATTRIBUTION,
  });
  assert.equal(calls.length, 0);
  assert.equal(log.mock.callCount(), 0);
  await assert.doesNotReject(enforceBudget("news", 1, DAY_MS));
  await assert.doesNotReject(enforceBudget("ai", 1, DAY_MS));
  t.mock.timers.tick(6 * 60 * 60 * 1000 - 1);
  assert.deepEqual(await getNews("coca-cola", deps(client, cg.cgGet)), answered);
  assert.equal(cg.calls.length, 2);
  t.mock.timers.tick(1);
  await getNews("coca-cola", deps(client, cg.cgGet));
  assert.equal(cg.calls.length, 4);
});

test("getNews asks the model only for the missing items and skips a link that CoinGecko already gave", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const known = "https://www.kucoin.com/announcement/ko";
  const cg = fakeCg({ "/news coca-cola-xstock": [cgNews("Listing news", known, 1), cgNews("Listing news, second copy", known, 2)] });
  const { client, calls } = fakeClient(answer([result(known), ...URLS.slice(0, 3).map((url) => result(url))], [why(known), ...URLS.slice(0, 3).map(why)]));
  const answered = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(
    answered.items.map(({ url, from }) => ({ url, from })),
    [
      { url: known, from: "coingecko" },
      { url: URLS[0], from: "web" },
      { url: URLS[1], from: "web" },
    ],
  );
  assert.equal(answered.attribution, ATTRIBUTION);
  assert.equal(calls.length, 1);
  assert.match(JSON.stringify(calls[0].messages[0].content), /up to 2 news items/);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: kept 2 of 4 reported items, report calls 1"]]);
});

test("getNews returns the CoinGecko items without AI_API_KEY and caches them 10 minutes only", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 14) });
  const log = t.mock.method(console, "error", () => {});
  delete process.env.AI_API_KEY;
  const cg = fakeCg({ "/insights coca-cola-xstock": [insight("Only insight", 1)] });
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  const answered = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(answered.items.map((item) => item.title), ["Only insight"]);
  assert.equal(answered.attribution, ATTRIBUTION);
  assert.equal(calls.length, 0);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: web search skipped, CONFIG_MISSING"]]);
  t.mock.timers.tick(10 * 60 * 1000 - 1);
  await getNews("coca-cola", deps(client, cg.cgGet));
  assert.equal(cg.calls.length, 2);
  process.env.AI_API_KEY = "test-ai-key";
  t.mock.timers.tick(1);
  const filled = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(filled.items.map((item) => item.from), ["coingecko", "web"]);
  assert.equal(cg.calls.length, 4);
});

test("getNews returns the CoinGecko items when the model is busy or fails, logs the code, and caches them 10 minutes, not 6 hours", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 14) });
  const log = t.mock.method(console, "error", () => {});
  process.env.NEWS_DAILY_CAP = "1";
  await enforceBudget("news", 1, DAY_MS);
  const cg = fakeCg({ "/news starbucks-xstock": [cgNews("Starbucks news", "https://a.example/sbux", 1)] });
  const { client, calls } = fakeClient(async () => {
    throw new Error("upstream body sk-ant-SECRET");
  });
  const busy = await getNews("starbucks", deps(client, cg.cgGet));
  assert.deepEqual(busy, {
    items: [{ title: "Starbucks news", url: "https://a.example/sbux", source: "Tree News", publishedAt: daysAgo(1), image: "https://assets.coingecko.com/a.png", whyItMatters: null, from: "coingecko" }],
    attribution: ATTRIBUTION,
  });
  assert.equal(calls.length, 0);
  t.mock.timers.tick(10 * 60 * 1000 - 1);
  assert.deepEqual(await getNews("starbucks", deps(client, cg.cgGet)), busy);
  assert.equal(cg.calls.length, 2);
  t.mock.timers.tick(1);
  process.env.NEWS_DAILY_CAP = "5";
  assert.deepEqual((await getNews("starbucks", deps(client, cg.cgGet))).items, busy.items);
  assert.equal(calls.length, 1);
  assert.equal(cg.calls.length, 4);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [
    ["news: web search skipped, BUSY"],
    ["news: request failed, status none"],
    ["news: web search skipped, UPSTREAM_ERROR"],
  ]);
});

test("getNews drops a CoinGecko entry without a usable title, date or https link, and cleans its text", async () => {
  const long = "y".repeat(300);
  const cg = fakeCg({
    "/insights coca-cola-xstock": [
      null,
      "text",
      { ...insight("x", 1), title: 5 },
      { ...insight("x", 1), title: " \u200b\u2028 " },
      { ...insight("No date", 1), posted_at: "yesterday" },
      { ...insight("Number date", 1), posted_at: 5 },
      { ...insight("\u202eClean\u2028 me\u0007", 1), description: ` \u200b ` },
      { ...insight(long, 2), description: long },
    ],
    "/news coca-cola-xstock": [
      cgNews("Plain http", "http://a.example/x", 1),
      cgNews("Too long", `https://a.example/${"a".repeat(2048)}`, 1),
      { ...cgNews("No url", "https://a.example/y", 1), url: null },
      cgNews("No source name", "https://www.example.org/z", 3, " \u200b "),
    ],
    "/insights starbucks-xstock": { error: "not a list" },
  });
  const { client } = fakeClient(answer([], []));
  const { items } = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(
    items.map(({ title, source, whyItMatters, url }) => ({ title, source, whyItMatters, url })),
    [
      { title: "Clean me", source: "CoinGecko", whyItMatters: null, url: null },
      { title: "y".repeat(200), source: "CoinGecko", whyItMatters: "y".repeat(200), url: null },
      { title: "No source name", source: "example.org", whyItMatters: null, url: "https://www.example.org/z" },
    ],
  );
  assert.deepEqual(await getNews("starbucks", deps(client, cg.cgGet)), { items: [] });
});

test("getNews keeps the image of a CoinGecko item only when it is an https url on a CoinGecko image host", async () => {
  const images = [
    "https://assets.coingecko.com/articles/images/1/large/a.jpg?1",
    "https://coin-images.coingecko.com/posts/images/2/large/b.png?2",
    "http://assets.coingecko.com/articles/images/3/large/c.jpg",
    "https://evil.example/d.jpg",
    "https://assets.coingecko.com.evil.example/e.jpg",
    "https://assets.coingecko.com:8443/f.jpg",
    "https://user@assets.coingecko.com/g.jpg",
    `https://assets.coingecko.com/${"h".repeat(2048)}`,
    5,
    undefined,
  ];
  const { client } = fakeClient(answer([], []));
  const kept: unknown[] = [];
  for (const [i, image] of images.entries()) {
    clearCache();
    const cg = fakeCg({ "/news coca-cola-xstock": [{ ...cgNews(`News ${i}`, `https://a.example/${i}`, 1), image }] });
    kept.push((await getNews("coca-cola", deps(client, cg.cgGet))).items[0].image);
  }
  assert.deepEqual(kept, [images[0], images[1], null, null, null, null, null, null, null, null]);
});

test("getNews keeps CoinGecko items from the last 30 days, insights first, one per title, newest first", async () => {
  const cg = fakeCg({
    "/insights coca-cola-xstock": [insight("Too old", 31), insight("Insight A", 2), insight("Same Title", 3)],
    "/news coca-cola-xstock": [cgNews("News C", "https://a.example/c", 1), cgNews("same title", "https://a.example/same", 0.05), cgNews("News B", "https://a.example/b", 0.1)],
    "/insights starbucks-xstock": [insight("Out of window", 31), insight("In window", 29)],
  });
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  const { items } = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(
    items.map(({ title, url }) => ({ title, url })),
    [
      { title: "News B", url: "https://a.example/b" },
      { title: "Insight A", url: null },
      { title: "Same Title", url: null },
    ],
  );
  assert.equal(calls.length, 0);
  const starbucks = await getNews("starbucks", deps(client, cg.cgGet));
  assert.deepEqual(starbucks.items.map((item) => item.title), ["In window", `Title of ${URLS[0]}`]);
  assert.equal(calls.length, 1);
});

test("getNews reads the recorded CoinGecko insights and news answers", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 14) });
  const insights = JSON.parse(fixtureText("insights-nvidia-xstock.json"));
  const news = JSON.parse(fixtureText("news-nvidia-xstock.json"));
  const cg = fakeCg({ "/insights nvidia-xstock": insights, "/news nvidia-xstock": news });
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  const answered = await getNews("nvidia", deps(client, cg.cgGet));
  assert.deepEqual(answered.items.slice(0, 2), [
    {
      title: "NVIDIA xStock (NVDAX) Tokenized Balance Adjustment Announced",
      url: null,
      source: "CoinGecko",
      publishedAt: "2026-12-01T22:56:27.918Z",
      image: null,
      whyItMatters: insights[0].description,
      from: "coingecko",
    },
    { title: news[0].title, url: news[0].url, source: "Tree News", publishedAt: "2026-12-01T22:25:00.000Z", image: news[0].image, whyItMatters: null, from: "coingecko" },
  ]);
  assert.equal(answered.items[2].from, "web");
  assert.equal(answered.items.length, 3);
  assert.equal(answered.attribution, ATTRIBUTION);
  assert.match(JSON.stringify(calls[0].messages[0].content), /up to 1 news item\b/);
});

test("getNews reads CoinGecko for at most 3 version coin ids of the brand from the mint index", async () => {
  const index = mintIndex([
    ["coca-cola", "coca-cola-xstock"],
    ["starbucks", "starbucks-xstock"],
    ["coca-cola", "coca-cola-ondo-tokenized-stock"],
    ["coca-cola", "coca-cola-xstock"],
    [null, "unknown-xstock"],
    ["coca-cola", "coca-cola-bstock"],
    ["coca-cola", "coca-cola-robinhood"],
  ]);
  const cg = fakeCg();
  const { client } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await getNews("coca-cola", deps(client, cg.cgGet, index));
  assert.deepEqual(cg.calls.sort(), [
    "/insights coca-cola-bstock",
    "/insights coca-cola-ondo-tokenized-stock",
    "/insights coca-cola-xstock",
    "/news coca-cola-bstock",
    "/news coca-cola-ondo-tokenized-stock",
    "/news coca-cola-xstock",
  ]);
});

test("getNews skips a coin id that CoinGecko does not know and logs any other CoinGecko failure with its status only", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const index = mintIndex([
    ["coca-cola", "coca-cola-xstock"],
    ["coca-cola", "coca-cola-ondo"],
    ["coca-cola", "coca-cola-bstock"],
  ]);
  const cg = fakeCg({
    "/insights coca-cola-xstock": new AppError("NOT_FOUND", "CoinGecko request failed (404)"),
    "/news coca-cola-xstock": new AppError("NOT_FOUND", "CoinGecko request failed (404)"),
    "/insights coca-cola-ondo": [insight("Ondo insight", 1)],
    "/news coca-cola-ondo": new AppError("UPSTREAM_ERROR", "CoinGecko request failed (500)"),
    "/insights coca-cola-bstock": new Error("socket closed SECRET-UPSTREAM"),
  });
  const { client, calls } = fakeClient(answer([result(URLS[0]), result(URLS[1])], [why(URLS[0]), why(URLS[1])]));
  const { items } = await getNews("coca-cola", deps(client, cg.cgGet, index));
  assert.deepEqual(items.map((item) => item.title), ["Ondo insight", `Title of ${URLS[0]}`, `Title of ${URLS[1]}`]);
  assert.equal(calls.length, 1);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments[0]).sort(), [
    "news: CoinGecko /insights failed, status none",
    "news: CoinGecko /news failed, status 500",
  ]);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map((c) => c.arguments)), /SECRET/);
});

test("getNews logs a failed mint index and asks the model for all 3 items", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const cg = fakeCg();
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  const failing = {
    ...deps(client, cg.cgGet),
    loadMintIndex: async (): Promise<Map<string, MintInfo>> => {
      throw new AppError("UPSTREAM_ERROR", "CoinGecko request failed (503)");
    },
  };
  const { items } = await getNews("coca-cola", failing);
  assert.equal(items.length, 1);
  assert.equal(cg.calls.length, 0);
  assert.equal(calls.length, 1);
  assert.match(JSON.stringify(calls[0].messages[0].content), /up to 3 news items/);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: CoinGecko version list failed, status 503"]]);
});

const TEN_MINUTES = 10 * 60 * 1000;
const SIX_HOURS = 6 * 60 * 60 * 1000;

test("getNews caches an answer for 10 minutes, not 6 hours, when a CoinGecko read failed, and asks again after that", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 14) });
  t.mock.method(console, "error", () => {});
  const cg = fakeCg({ "/news coca-cola-xstock": new AppError("UPSTREAM_ERROR", "CoinGecko request failed (500)") });
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  const first = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(first.items.map((item) => item.from), ["web"]);
  t.mock.timers.tick(TEN_MINUTES - 1);
  assert.deepEqual(await getNews("coca-cola", deps(client, cg.cgGet)), first);
  assert.equal(calls.length, 1);
  assert.equal(cg.calls.length, 2);
  t.mock.timers.tick(1);
  await getNews("coca-cola", deps(client, cg.cgGet));
  assert.equal(calls.length, 2);
  assert.equal(cg.calls.length, 4);
});

test("getNews caches a full answer of 3 CoinGecko items for 10 minutes when one other CoinGecko read failed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 14) });
  t.mock.method(console, "error", () => {});
  const index = mintIndex([
    ["coca-cola", "coca-cola-xstock"],
    ["coca-cola", "coca-cola-ondo"],
  ]);
  const cg = fakeCg({
    "/insights coca-cola-xstock": [insight("One", 1), insight("Two", 2), insight("Three", 3)],
    "/news coca-cola-ondo": new AppError("UPSTREAM_ERROR", "CoinGecko request failed (500)"),
  });
  const { client, calls } = fakeClient(answer([], []));
  assert.equal((await getNews("coca-cola", deps(client, cg.cgGet, index))).items.length, 3);
  t.mock.timers.tick(TEN_MINUTES);
  await getNews("coca-cola", deps(client, cg.cgGet, index));
  assert.equal(cg.calls.length, 8);
  assert.equal(calls.length, 0);
});

test("getNews caches a failed mint index answer for 10 minutes, not 6 hours", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 14) });
  t.mock.method(console, "error", () => {});
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  const failing = {
    ...deps(client),
    loadMintIndex: async (): Promise<Map<string, MintInfo>> => {
      throw new AppError("UPSTREAM_ERROR", "CoinGecko request failed (503)");
    },
  };
  await getNews("coca-cola", failing);
  t.mock.timers.tick(TEN_MINUTES - 1);
  await getNews("coca-cola", failing);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await getNews("coca-cola", failing);
  assert.equal(calls.length, 2);
});

test("getNews still caches an answer for 6 hours when CoinGecko only does not know a coin id", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 14) });
  const cg = fakeCg({
    "/insights coca-cola-xstock": new AppError("NOT_FOUND", "CoinGecko request failed (404)"),
    "/news coca-cola-xstock": new AppError("NOT_FOUND", "CoinGecko request failed (404)"),
  });
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await getNews("coca-cola", deps(client, cg.cgGet));
  t.mock.timers.tick(SIX_HOURS - 1);
  await getNews("coca-cola", deps(client, cg.cgGet));
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await getNews("coca-cola", deps(client, cg.cgGet));
  assert.equal(calls.length, 2);
});

test("getNews makes no model call when CoinGecko answers BUSY, and throws BUSY without CoinGecko items", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const busy = new AppError("BUSY", "Service is busy, try again later");
  const cg = fakeCg({ "/insights coca-cola-xstock": busy, "/news coca-cola-xstock": busy });
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await assert.rejects(getNews("coca-cola", deps(client, cg.cgGet)), { code: "BUSY" });
  await assert.rejects(getNews("coca-cola", deps(client, cg.cgGet)), { code: "BUSY" });
  assert.equal(calls.length, 0);
  assert.equal(cg.calls.length, 4);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments[0]), [
    "news: CoinGecko /insights failed, status BUSY",
    "news: CoinGecko /news failed, status BUSY",
    "news: CoinGecko /insights failed, status BUSY",
    "news: CoinGecko /news failed, status BUSY",
  ]);
  const unavailable = {
    ...deps(client, cg.cgGet),
    loadMintIndex: async (): Promise<Map<string, MintInfo>> => {
      throw busy;
    },
  };
  await assert.rejects(getNews("starbucks", unavailable), { code: "BUSY" });
  assert.equal(calls.length, 0);
});

test("getNews returns the CoinGecko items without a model call when another CoinGecko read answers BUSY, and caches them 10 minutes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 14) });
  const log = t.mock.method(console, "error", () => {});
  const cg = fakeCg({
    "/insights coca-cola-xstock": [insight("Only insight", 1)],
    "/news coca-cola-xstock": new AppError("BUSY", "Service is busy, try again later"),
  });
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  const answered = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(answered.items.map((item) => item.title), ["Only insight"]);
  assert.equal(answered.attribution, ATTRIBUTION);
  assert.equal(calls.length, 0);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments[0]), ["news: CoinGecko /news failed, status BUSY", "news: web search skipped, CoinGecko BUSY"]);
  t.mock.timers.tick(TEN_MINUTES - 1);
  await getNews("coca-cola", deps(client, cg.cgGet));
  assert.equal(cg.calls.length, 2);
  t.mock.timers.tick(1);
  await getNews("coca-cola", deps(client, cg.cgGet));
  assert.equal(cg.calls.length, 4);
});

test("getNews keeps only CoinGecko news of type news that relate to at most 3 coins", async () => {
  const many = ["a-xstock", "b-xstock", "c-xstock", "d-xstock"];
  const cg = fakeCg({
    "/news coca-cola-xstock": [
      { ...cgNews("Guide", "https://a.example/guide", 1), type: "guide" },
      { ...cgNews("No type", "https://a.example/none", 1), type: undefined },
      { ...cgNews("Other type", "https://a.example/other", 1), type: "News" },
      { ...cgNews("Three coins", "https://a.example/three", 1), related_coin_ids: many.slice(0, 3) },
      { ...cgNews("Four coins", "https://a.example/four", 1), related_coin_ids: many },
      { ...cgNews("No coins list", "https://a.example/nolist", 1), related_coin_ids: undefined },
      { ...cgNews("Coins text", "https://a.example/text", 1), related_coin_ids: "coca-cola-xstock" },
      { ...cgNews("No coins", "https://a.example/empty", 1), related_coin_ids: [] },
    ],
  });
  const { client } = fakeClient(answer([], []));
  const { items } = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(items.map((item) => item.title).sort(), ["No coins", "Three coins"]);
});

test("getNews keeps the type and coin count rules for news only, not for insights", async () => {
  const cg = fakeCg({
    "/insights coca-cola-xstock": [{ ...insight("Many coins insight", 1), related_coin_ids: ["a", "b", "c", "d", "e"], type: "guide" }],
  });
  const { client } = fakeClient(answer([], []));
  const { items } = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(items.map((item) => item.title), ["Many coins insight"]);
});

test("getNews drops a CoinGecko item dated more than 1 hour in the future and keeps one that is up to 1 hour ahead", async () => {
  const cg = fakeCg({
    "/insights coca-cola-xstock": [insight("Insight tomorrow", -1), insight("Insight in 30 minutes", -(30 / 1440)), insight("Insight in 2 hours", -(120 / 1440))],
    "/news coca-cola-xstock": [cgNews("News tomorrow", "https://a.example/tomorrow", -1), cgNews("News in 59 minutes", "https://a.example/soon", -(59 / 1440)), cgNews("News in 61 minutes", "https://a.example/later", -(61 / 1440))],
  });
  const { client } = fakeClient(answer([], []));
  const { items } = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(items.map((item) => item.title).sort(), ["Insight in 30 minutes", "News in 59 minutes"]);
});

test("getNews drops an item whose url is not in the search results", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const real = "https://www.reuters.com/business/coca-cola-1";
  const invented = [
    "https://www.reuters.com/business/coca-cola-made-up",
    `${real}/`,
    `${real}?ref=x`,
    "https://www.reuters.com/business/Coca-Cola-1",
  ];
  const { client } = fakeClient(answer([result(real)], [...invented.map(why), why(real)]));
  const { items } = await getNews("coca-cola", deps(client));
  assert.deepEqual(items.map((item) => item.url), [real]);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: kept 1 of 5 reported items, report calls 1"]]);
});

test("getNews matches a reported url with or without the citation marker of the search result, and returns the url without it", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const marked = [result(`${URLS[0]}#1`), result(`${URLS[1]}#12`), result(`${URLS[2]}#chapter-3`)];
  const { client } = fakeClient(answer(marked, [why(URLS[0]), why(`${URLS[1]}#12`), why(`${URLS[2]}#chapter-3`)]));
  assert.deepEqual((await getNews("coca-cola", deps(client))).items.map((item) => item.url), [URLS[0], URLS[1], `${URLS[2]}#chapter-3`]);
  assert.equal(log.mock.callCount(), 0);
});

test("getNews keeps one item when two results are the same page with different citation markers", async (t) => {
  t.mock.method(console, "error", () => {});
  const { client } = fakeClient(answer([result(`${URLS[0]}#1`), result(`${URLS[0]}#2`)], [why(`${URLS[0]}#1`), why(`${URLS[0]}#2`)]));
  assert.deepEqual((await getNews("coca-cola", deps(client))).items.map((item) => item.url), [URLS[0]]);
});

test("getNews caches per brand for 6 hours", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 9) });
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  const first = await getNews("coca-cola", deps(client));
  assert.equal(first.items.length, 1);
  assert.deepEqual(await getNews("coca-cola", deps(client)), first);
  assert.equal(calls.length, 1);
  await getNews("starbucks", deps(client));
  assert.equal(calls.length, 2);
  t.mock.timers.tick(6 * 60 * 60 * 1000 - 1);
  await getNews("coca-cola", deps(client));
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  await getNews("coca-cola", deps(client));
  assert.equal(calls.length, 3);
});

test("getNews rejects an id that is not in the RWA list with NOT_FOUND and never calls the model", async () => {
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  for (const id of ["no-such-brand", "", "__proto__", "Coca-Cola"]) {
    await assert.rejects(getNews(id, deps(client)), { code: "NOT_FOUND" }, id);
  }
  assert.equal(calls.length, 0);
});

test("getNews makes no model call when the RWA list fails to load", async () => {
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  const failing = async (): Promise<RwaEntry[]> => {
    throw new AppError("UPSTREAM_ERROR", "CoinGecko request failed");
  };
  await assert.rejects(getNews("coca-cola", { client, loadRwaList: failing }), { code: "UPSTREAM_ERROR" });
  assert.equal(calls.length, 0);
  assert.equal((await getNews("coca-cola", deps(client))).items.length, 1);
});

test("getNews drops a url that is not https", async (t) => {
  t.mock.method(console, "error", () => {});
  const urls = ["http://www.reuters.com/a", "ftp://reuters.com/b", "javascript:alert(1)", "not a url", "https://apnews.com/c"];
  const { client } = fakeClient(answer(urls.map((url) => result(url)), urls.map(why)));
  const { items } = await getNews("coca-cola", deps(client));
  assert.deepEqual(items.map((item) => item.url), ["https://apnews.com/c"]);
});

test("getNews takes title and source from the search result, not from the model, and the date from the result before the report", async () => {
  const urls = ["https://www.apnews.com/article/one", "https://news.example.co.uk/two", "https://news.example.org/three"];
  const resultDate = new Date(Date.now() - 4 * DAY_MS).toUTCString();
  const { client } = fakeClient(
    answer(
      [result(urls[0], "AP title", resultDate), result(urls[1], "Example title", "2 days ago"), result(urls[2], "Old title", day(40))],
      urls.map((url) => ({ ...why(url), title: "Model title", source: "evil.example" })),
    ),
  );
  const { items } = await getNews("coca-cola", deps(client));
  assert.deepEqual(
    items.map(({ title, source, publishedAt }) => ({ title, source, publishedAt })),
    [
      { title: "AP title", source: "apnews.com", publishedAt: new Date(Date.parse(resultDate)).toISOString() },
      { title: "Example title", source: "news.example.co.uk", publishedAt: dayIso(2) },
    ],
  );
});

test("getNews keeps a web item only with a date from the last 30 days and at most 1 day ahead, and drops the rest", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 15, 12) });
  const log = t.mock.method(console, "error", () => {});
  const dated: Array<[string, unknown]> = [
    ["thirty-one-days", "2026-11-14"],
    ["just-over-thirty-days", "2026-11-15T11:59:59Z"],
    ["two-days-ahead", "2026-12-17T12:00:01Z"],
    ["words", "2 days ago"],
    ["empty", ""],
    ["number", 20261210],
    ["missing", undefined],
    ["today", "2026-12-15"],
    ["thirty-days", "2026-11-15T12:00:00Z"],
    ["tomorrow", "2026-12-16"],
  ];
  const urls = dated.map(([name]) => `https://apnews.com/${name}`);
  const reports = dated.map(([, publishedAt], i) => ({ url: urls[i], whyItMatters: "It matters.", ...(publishedAt === undefined ? {} : { publishedAt }) }));
  const { client } = fakeClient(answer(urls.map((url) => result(url)), reports));
  const { items } = await getNews("coca-cola", deps(client));
  assert.deepEqual(
    items.map(({ url, publishedAt }) => ({ url, publishedAt })),
    [
      { url: urls[7], publishedAt: "2026-12-15T00:00:00.000Z" },
      { url: urls[8], publishedAt: "2026-11-15T12:00:00.000Z" },
      { url: urls[9], publishedAt: "2026-12-16T00:00:00.000Z" },
    ],
  );
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: kept 3 of 10 reported items, report calls 1"]]);
});

test("getNews drops a web item whose search result date is too old, even when the report gives a recent date", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 15, 12) });
  t.mock.method(console, "error", () => {});
  const urls = ["https://apnews.com/old-result", "https://apnews.com/new-result"];
  const { client } = fakeClient(answer([result(urls[0], "Old", "October 1, 2026"), result(urls[1], "New", "December 12, 2026")], urls.map(why)));
  const answered = await getNews("coca-cola", deps(client));
  assert.deepEqual(answered.items.map((item) => item.url), [urls[1]]);
  assert.equal(answered.items[0].publishedAt, new Date("December 12, 2026").toISOString());
});

test("getNews drops a duplicate url and an item with no reason, removes invisible characters and cuts text to 200", async (t) => {
  t.mock.method(console, "error", () => {});
  const urls = ["https://apnews.com/a", "https://apnews.com/b", "https://apnews.com/c"];
  const long = "x".repeat(300);
  const { client } = fakeClient(
    answer(
      [result(urls[0], "\u202eLine one\u2028 line\u200b two\u0007\u2029", "\u200e2 days ago\n"), result(urls[1], long), result(urls[2])],
      [why(urls[0]), { ...why(urls[0]), whyItMatters: "Again." }, { ...why(urls[2]), whyItMatters: " \n\t\u200b\u2028 " }, { ...why(urls[1]), whyItMatters: `Grows\r\n${long}` }],
    ),
  );
  const { items } = await getNews("coca-cola", deps(client));
  assert.deepEqual(
    items.map(({ url, title, publishedAt, whyItMatters }) => ({ url, title, publishedAt, whyItMatters })),
    [
      { url: urls[0], title: "Line one line two", publishedAt: dayIso(2), whyItMatters: `Why ${urls[0]} matters.` },
      { url: urls[1], title: "x".repeat(200), publishedAt: dayIso(2), whyItMatters: `Grows ${long}`.slice(0, 200) },
    ],
  );
});

test("getNews drops a url over 2048 characters and a search result without a string title", async (t) => {
  t.mock.method(console, "error", () => {});
  const base = "https://apnews.com/";
  const tooLong = `${base}${"a".repeat(2049 - base.length)}`;
  const longest = `${base}${"b".repeat(2048 - base.length)}`;
  const noTitle = `${base}no-title`;
  const numberTitle = `${base}number-title`;
  const numberAge = `${base}number-age`;
  const results = [
    result(tooLong),
    { type: "web_search_result", url: noTitle, page_age: null, encrypted_content: "enc" },
    { ...result(numberTitle), title: 5 },
    { type: "web_search_result", url: 5, title: "Number url", page_age: null, encrypted_content: "enc" },
    result(longest),
    { ...result(numberAge), page_age: 7 },
  ];
  const { client } = fakeClient(answer(results, [tooLong, noTitle, numberTitle, longest, numberAge].map(why)));
  const { items } = await getNews("coca-cola", deps(client));
  assert.deepEqual(
    items.map(({ url, publishedAt }) => ({ url, publishedAt })),
    [
      { url: longest, publishedAt: dayIso(2) },
      { url: numberAge, publishedAt: dayIso(2) },
    ],
  );
  assert.equal(tooLong.length, 2049);
  assert.equal(longest.length, 2048);
});

test("getNews cuts text by code points, so an emoji at the cut stays whole", async () => {
  const title = `${"x".repeat(199)}\u{1F600}tail`;
  const { client } = fakeClient(answer([result(URLS[0], title)], [{ ...why(URLS[0]), whyItMatters: title }]));
  const [item] = (await getNews("coca-cola", deps(client))).items;
  for (const text of [item.title, item.whyItMatters]) {
    assert.equal(text, `${"x".repeat(199)}\u{1F600}`);
    assert.ok(text.isWellFormed());
  }
});

test("getNews ignores a report that is not a list of url and reason pairs, another tool, and a failed search", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const inputs = [{}, { items: "none" }, { items: [null, 5, "x", { url: 5, whyItMatters: "y" }, { url: URLS[0], whyItMatters: 5 }] }];
  for (const input of inputs) {
    clearCache();
    const { client } = fakeClient(message("tool_use", [...searched("srvtoolu_1", [result(URLS[0])]), { type: "tool_use", id: "toolu_1", name: "report_news", input }]));
    assert.deepEqual(await getNews("coca-cola", deps(client)), { items: [] }, JSON.stringify(input));
  }
  const other = fakeClient(message("tool_use", [...searched("srvtoolu_1", [result(URLS[0])]), { type: "tool_use", id: "toolu_1", name: "other", input: { items: [why(URLS[0])] } }]));
  clearCache();
  assert.deepEqual(await getNews("coca-cola", deps(other.client)), { items: [] });
  const failed = fakeClient(message("tool_use", [{ type: "web_search_tool_result", tool_use_id: "s", content: { type: "web_search_tool_result_error", error_code: "unavailable" } }, report([why(URLS[0])])]));
  clearCache();
  assert.deepEqual(await getNews("coca-cola", deps(failed.client)), { items: [] });
  assert.deepEqual(log.mock.calls.map((c) => c.arguments[0]), [
    "news: no usable answer, stop_reason tool_use",
    "news: no usable answer, stop_reason tool_use",
    "news: kept 0 of 5 reported items, report calls 1",
    "news: no usable answer, stop_reason tool_use",
    "news: no usable answer, stop_reason tool_use",
    "news: kept 0 of 1 reported items, report calls 1",
    "news: no usable answer, stop_reason tool_use",
  ]);
});

test("getNews logs nothing when it keeps every reported item or the report is empty", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  for (const reply of [answer([result(URLS[0]), result(URLS[1])], [why(URLS[1]), why(URLS[0])]), answer([result(URLS[0])], [])]) {
    clearCache();
    await getNews("coca-cola", deps(fakeClient(reply).client));
  }
  assert.equal(log.mock.callCount(), 0);
});

test("getNews makes one model call and reads the report_news call whatever the stop reason, except refusal and max_tokens", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  for (const stop of ["tool_use", "end_turn", "stop_sequence", "pause_turn"]) {
    clearCache();
    const { client, calls } = fakeClient(message(stop, [...searched("srvtoolu_1", [result(URLS[0])]), report([why(URLS[0])])]), answer([result(URLS[1])], [why(URLS[1])]));
    assert.deepEqual((await getNews("coca-cola", deps(client))).items.map((item) => item.url), [URLS[0]], stop);
    assert.equal(calls.length, 1, stop);
    assert.ok(!("container" in calls[0]), stop);
  }
  clearCache();
  const paused = fakeClient(message("pause_turn", searched("srvtoolu_1", [result(URLS[0])])), answer([result(URLS[0])], [why(URLS[0])]));
  assert.deepEqual((await getNews("coca-cola", deps(paused.client))).items, []);
  assert.equal(paused.calls.length, 1);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: no usable answer, stop_reason pause_turn"]]);
});

test("getNews gives no items on a refusal, a stop without the report or a report whose items are all dropped, and caches that answer 10 minutes only", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 9) });
  const log = t.mock.method(console, "error", () => {});
  const secret = "SECRET-PAGE-TEXT";
  const replies = [
    message("refusal", [...searched("srvtoolu_1", [result(URLS[0])]), report([why(URLS[0])])]),
    message("max_tokens", [...searched("srvtoolu_1", [result(URLS[0])]), report([why(URLS[0])])]),
    message("end_turn", [...searched("srvtoolu_1", [result(URLS[0])]), { type: "text", text: `${secret} ${URLS[0]}` }]),
    message("tool_use", [...searched("srvtoolu_1", [result(URLS[0])]), { type: "tool_use", id: "toolu_1", name: "report_news", input: { list: [why(URLS[0])] } }]),
    message("tool_use", [...searched("srvtoolu_1", [result(URLS[0])]), report([why(URLS[4])])]),
    message("tool_use", [{ type: "web_search_tool_result", tool_use_id: "s", content: [null, 5] }, report([why(URLS[0])])]),
  ];
  for (const reply of replies) {
    clearCache();
    const { client, calls } = fakeClient(reply, answer([result(URLS[0])], [why(URLS[0])]));
    assert.deepEqual(await getNews("coca-cola", deps(client)), { items: [] });
    t.mock.timers.tick(10 * 60 * 1000 - 1);
    assert.deepEqual(await getNews("coca-cola", deps(client)), { items: [] });
    assert.equal(calls.length, 1);
    t.mock.timers.tick(1);
    assert.deepEqual((await getNews("coca-cola", deps(client))).items.map((item) => item.url), [URLS[0]]);
    assert.equal(calls.length, 2);
  }
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [
    ["news: no usable answer, stop_reason refusal"],
    ["news: no usable answer, stop_reason max_tokens"],
    ["news: no usable answer, stop_reason end_turn"],
    ["news: no usable answer, stop_reason tool_use"],
    ["news: kept 0 of 1 reported items, report calls 1"],
    ["news: no usable answer, stop_reason tool_use"],
    ["news: kept 0 of 1 reported items, report calls 1"],
    ["news: no usable answer, stop_reason tool_use"],
  ]);
  for (const call of log.mock.calls) assert.doesNotMatch(JSON.stringify(call.arguments), new RegExp(secret));
});

test("getNews merges the items of every report_news call, still at most 3, and logs the count of report calls", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const results = searched("srvtoolu_1", [result(URLS[0]), result(URLS[1]), result(URLS[2]), result(URLS[3])]);
  const call = (items: unknown) => ({ type: "tool_use", id: "toolu_1", name: "report_news", input: { items } });
  const replies = [
    message("tool_use", [...results, call([why(URLS[0])]), call([why(URLS[1]), why(URLS[0]), why(URLS[2]), why(URLS[3])])]),
    message("tool_use", [...results, call("none"), { type: "tool_use", id: "toolu_2", name: "report_news", input: null }, call([why(URLS[3])])]),
  ];
  const urls = [];
  for (const reply of replies) {
    clearCache();
    urls.push((await getNews("coca-cola", deps(fakeClient(reply).client))).items.map((item) => item.url));
  }
  assert.deepEqual(urls, [[URLS[0], URLS[1], URLS[2]], [URLS[3]]]);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: kept 3 of 5 reported items, report calls 2"], ["news: kept 1 of 1 reported items, report calls 3"]]);
});

test("the news docs do not call the web searches paid, because DeepSeek bills only the tokens of their results", () => {
  for (const file of ["../../README.md", "../../TECHNICAL.md", "./news.ts", "../../apps/api/routes/news.ts"]) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), "utf8"), /paid web search/i, file);
  }
});

test("getNews caches a real report_news call with an empty list for 6 hours", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 9) });
  const { client, calls } = fakeClient(answer([result(URLS[0])], []), answer([result(URLS[0])], [why(URLS[0])]));
  assert.deepEqual(await getNews("coca-cola", deps(client)), { items: [] });
  t.mock.timers.tick(6 * 60 * 60 * 1000 - 1);
  assert.deepEqual(await getNews("coca-cola", deps(client)), { items: [] });
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  assert.equal((await getNews("coca-cola", deps(client))).items.length, 1);
  assert.equal(calls.length, 2);
});

test("getNews joins concurrent calls for one brand into one model call", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { client, calls } = fakeClient(async () => {
    await gate;
    return answer([result(URLS[0])], [why(URLS[0])]);
  });
  const both = Promise.all([getNews("coca-cola", deps(client)), getNews("coca-cola", deps(client))]);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const [a, b] = await both;
  assert.equal(calls.length, 1);
  assert.deepEqual(a, b);
  assert.equal(a.items.length, 1);
});

test("getNews maps a failed call to UPSTREAM_ERROR, never logs upstream text, and does not cache the failure", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { client, calls } = fakeClient(async () => {
    throw new Error("upstream body sk-ant-SECRET");
  }, answer([result(URLS[0])], [why(URLS[0])]));
  await assert.rejects(getNews("coca-cola", deps(client)), { code: "UPSTREAM_ERROR", message: "News request failed" });
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: request failed, status none"]]);
  assert.equal((await getNews("coca-cola", deps(client))).items.length, 1);
  assert.equal(calls.length, 2);
});

test("getNews keeps the CoinGecko items after a 200 answer with an error body, and caches them 10 minutes only", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 14) });
  const log = t.mock.method(console, "error", () => {});
  const cg = fakeCg({ "/insights coca-cola-xstock": [insight("Only insight", 1)] });
  const { client, calls } = fakeClient({ type: "error", error: { type: "overloaded_error", message: "generation failed SECRET" }, usage: { input_tokens: 10, output_tokens: 0 } }, answer([result(URLS[0])], [why(URLS[0])]));
  const partial = await getNews("coca-cola", deps(client, cg.cgGet));
  assert.deepEqual(partial.items.map((item) => item.title), ["Only insight"]);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: request failed, status 200"], ["news: web search skipped, UPSTREAM_ERROR"]]);
  t.mock.timers.tick(10 * 60 * 1000 - 1);
  assert.deepEqual(await getNews("coca-cola", deps(client, cg.cgGet)), partial);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual((await getNews("coca-cola", deps(client, cg.cgGet))).items.map((item) => item.from), ["coingecko", "web"]);
  assert.equal(calls.length, 2);
});

test("GET /api/news/[id] answers 200 with the CoinGecko items when the model API answers 200 with an error body", async (t) => {
  t.mock.method(console, "error", () => {});
  const recent = insight("Coca-Cola insight", 1);
  fakeCoinGeckoFetch(t, { "/insights": [recent] });
  const requests = await fakeApi(t, { type: "error", error: { type: "overloaded_error", message: "generation failed SECRET" }, usage: { input_tokens: 10, output_tokens: 0 } });
  const res = await newsRequest("coca-cola", { "x-forwarded-for": "203.0.113.51" });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).items.map((item: { title: string }) => item.title), ["Coca-Cola insight"]);
  assert.equal(requests.length, 1);
});

test("getNews with an AI_BASE_URL that is not https throws CONFIG_MISSING and spends no budget", async () => {
  process.env.NEWS_DAILY_CAP = "1";
  process.env.AI_BASE_URL = "http://api.example.com/anthropic";
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await assert.rejects(getNews("coca-cola", deps(client)), { code: "CONFIG_MISSING" });
  await assert.rejects(getNews("coca-cola", deps(client)), { code: "CONFIG_MISSING" });
  assert.equal(calls.length, 0);
  delete process.env.AI_BASE_URL;
  assert.equal((await getNews("coca-cola", deps(client))).items.length, 1);
  await assert.rejects(getNews("starbucks", deps(client)), { code: "BUSY" });
  assert.equal(calls.length, 1);
});

test("getNews without AI_API_KEY throws CONFIG_MISSING and spends no budget", async () => {
  process.env.NEWS_DAILY_CAP = "1";
  delete process.env.AI_API_KEY;
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await assert.rejects(getNews("coca-cola", deps(client)), { code: "CONFIG_MISSING" });
  await assert.rejects(getNews("coca-cola", deps(client)), { code: "CONFIG_MISSING" });
  assert.equal(calls.length, 0);
  process.env.AI_API_KEY = "test-ai-key";
  assert.equal((await getNews("coca-cola", deps(client))).items.length, 1);
  await assert.rejects(getNews("starbucks", deps(client)), { code: "BUSY" });
  assert.equal(calls.length, 1);
});

test("getNews checks the news budget before the ai budget, so a used-up news budget makes no model call and spends no ai unit", async () => {
  process.env.NEWS_DAILY_CAP = "1";
  process.env.AI_DAILY_CAP = "2";
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await getNews("coca-cola", deps(client));
  await assert.rejects(getNews("starbucks", deps(client)), { code: "BUSY" });
  assert.equal(calls.length, 1);
  await assert.doesNotReject(enforceBudget("ai", 2, DAY_MS));
  await assert.rejects(enforceBudget("ai", 2, DAY_MS), { code: "BUSY" });
});

test("getNews stops at a used-up ai budget", async () => {
  process.env.AI_DAILY_CAP = "1";
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await getNews("coca-cola", deps(client));
  await assert.rejects(getNews("starbucks", deps(client)), { code: "BUSY" });
  assert.equal(calls.length, 1);
});

test("getNews uses NEWS_MODEL and sends no betas and no fallbacks", async () => {
  process.env.NEWS_MODEL = "deepseek-v4-pro";
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await getNews("coca-cola", deps(client));
  assert.equal(calls[0].model, "deepseek-v4-pro");
  assert.ok(!("betas" in calls[0]));
  assert.ok(!("fallbacks" in calls[0]));
});

/**
 * Starts a local HTTP server in place of the DeepSeek API and points the real SDK client at it through AI_BASE_URL,
 * so a route test runs the whole path without a network call or a billed request. Every request gets `reply` with status 200.
 */
async function fakeApi(t: { after(fn: () => void): void }, reply: unknown) {
  const requests: Array<{ method?: string; url?: string; body: any }> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  process.env.AI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return requests;
}

function newsRequest(id: string, headers: Record<string, string>) {
  return GET(new Request(`http://localhost/api/news/${id}`, { headers }), { params: Promise.resolve({ id }) });
}

/**
 * Replaces the global fetch for CoinGecko URLs only: the RWA list, one issuer for the mint index, and the given bodies
 * for other paths such as `/insights` (an empty list when not given). Every other URL, such as the local fake DeepSeek API,
 * goes to the real fetch. Returns each CoinGecko path with its query.
 */
function fakeCoinGeckoFetch(t: TestContext, bodies: Record<string, unknown>): string[] {
  const realFetch = globalThis.fetch;
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "pro-api.coingecko.com") return realFetch(input, init);
    const path = url.pathname.replace(/^\/api\/v3/, "");
    paths.push(`${path}${url.search}`);
    if (path === "/rwas/list") return new Response(rwaList);
    if (path === "/rwas/issuers/list") return Response.json([{ id: "xstocks-ecosystem", name: "xStocks" }]);
    if (path === "/rwas/issuers/xstocks-ecosystem") return new Response(fixtureText("issuer-xstocks.json"));
    return Response.json(bodies[path] ?? []);
  });
  return paths;
}

test("GET /api/news/[id] answers 200 with CoinGecko and web items through the real fetch and SDK paths", async (t) => {
  const recent = insight("Coca-Cola insight", 1);
  const cgPaths = fakeCoinGeckoFetch(t, { "/insights": [recent] });
  const requests = await fakeApi(t, answer([result(URLS[0], "Coca-Cola news")], [why(URLS[0])]));
  const res = await newsRequest("coca-cola", { "x-forwarded-for": "203.0.113.50" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), {
    items: [
      { title: "Coca-Cola insight", url: null, source: "CoinGecko", publishedAt: recent.posted_at, image: null, whyItMatters: "What Coca-Cola insight means.", from: "coingecko" },
      { title: "Coca-Cola news", url: URLS[0], source: "reuters.com", publishedAt: dayIso(2), image: null, whyItMatters: `Why ${URLS[0]} matters.`, from: "web" },
    ],
    attribution: ATTRIBUTION,
  });
  assert.ok(cgPaths.includes("/insights?coin_id=coca-cola-xstock"), cgPaths.join(" "));
  assert.ok(cgPaths.includes("/news?coin_id=coca-cola-xstock"), cgPaths.join(" "));
  assert.equal(requests.length, 1);
  assert.match(JSON.stringify(requests[0].body.messages[0].content), /up to 2 news items/);
  assert.equal(requests[0].method, "POST");
  assert.match(requests[0].url ?? "", /^\/v1\/messages/);
  assert.equal(requests[0].body.model, "deepseek-flash");
  assert.deepEqual(requests[0].body.thinking, { type: "disabled" });
  assert.deepEqual(requests[0].body.tools[0], { type: "web_search_20250305", name: "web_search", max_uses: 3 });
  assert.equal(requests[0].body.tools[1].name, "report_news");
  assert.equal((await newsRequest("coca-cola", { "x-forwarded-for": "203.0.113.50" })).status, 200);
  assert.equal(requests.length, 1);
});

test("GET /api/news/[id] refuses a cross-site request with 403", async () => {
  const res = await newsRequest("coca-cola", { "sec-fetch-site": "cross-site", "x-forwarded-for": "203.0.113.30" });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.code, "FORBIDDEN");
});

test("GET /api/news/[id] answers 404 for an unknown id and limits one address to 30 calls a minute", async () => {
  await loadRwaList({ fetch: async () => new Response(rwaList) });
  const statuses: number[] = [];
  for (let i = 0; i < 30; i++) statuses.push((await newsRequest("no-such-brand", { "x-forwarded-for": "203.0.113.31" })).status);
  assert.deepEqual(statuses, Array(30).fill(404));
  const limited = await newsRequest("no-such-brand", { "x-forwarded-for": "203.0.113.31" });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("cache-control"), "no-store");
  assert.equal((await newsRequest("no-such-brand", { "x-forwarded-for": "203.0.113.32" })).status, 404);
});

test("GET /api/news/[id] allows one address 60 calls a day", async (t) => {
  clearRateLimits();
  t.after(() => clearRateLimits());
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 9) });
  await loadRwaList({ fetch: async () => new Response(rwaList) });
  const statuses: number[] = [];
  for (let minute = 0; minute < 2; minute++) {
    for (let i = 0; i < 30; i++) statuses.push((await newsRequest("no-such-brand", { "x-forwarded-for": "203.0.113.40" })).status);
    t.mock.timers.tick(60_000);
  }
  assert.deepEqual(statuses, Array(60).fill(404));
  const limited = await newsRequest("no-such-brand", { "x-forwarded-for": "203.0.113.40" });
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.code, "RATE_LIMITED");
  assert.equal((await newsRequest("no-such-brand", { "x-forwarded-for": "203.0.113.41" })).status, 404);
  t.mock.timers.tick(DAY_MS);
  await loadRwaList({ fetch: async () => new Response(rwaList) });
  assert.equal((await newsRequest("no-such-brand", { "x-forwarded-for": "203.0.113.40" })).status, 404);
});
