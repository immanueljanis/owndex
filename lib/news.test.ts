import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { AppError } from "./http.ts";
import { clearCache } from "./cache.ts";
import { clearRateLimits, enforceBudget } from "./rate-limit.ts";
import { loadRwaList, type RwaEntry } from "./rwa.ts";
import { getNews } from "./news.ts";
import { GET } from "../app/api/news/[id]/route.ts";

const DAY_MS = 86_400_000;
const LIST: RwaEntry[] = [
  { id: "coca-cola", symbol: "KO", name: "Coca-Cola", assetType: "stock" },
  { id: "starbucks", symbol: "SBUX", name: "Starbucks", assetType: "stock" },
];
const rwaList = readFileSync(new URL("./__fixtures__/rwas-list.json", import.meta.url), "utf8");
const saved = {
  COINGECKO_API_KEY: process.env.COINGECKO_API_KEY,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  NEWS_MODEL: process.env.NEWS_MODEL,
  NEWS_DAILY_CAP: process.env.NEWS_DAILY_CAP,
  AI_DAILY_CAP: process.env.AI_DAILY_CAP,
  ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
};

beforeEach(() => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
  delete process.env.NEWS_MODEL;
  delete process.env.NEWS_DAILY_CAP;
  delete process.env.AI_DAILY_CAP;
  delete process.env.ANTHROPIC_BASE_URL;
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

function message(stopReason: string, content: unknown[], container: { id: string } | null = null) {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    container,
    content,
    stop_reason: stopReason,
    stop_details: stopReason === "refusal" ? { type: "refusal", category: null, explanation: null } : null,
    usage: { input_tokens: 10, output_tokens: 10 },
  };
}

function result(url: string, title = `Title of ${url}`, pageAge: string | null = "December 9, 2026") {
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
  return { url, whyItMatters: `Why ${url} matters.` };
}

/**
 * A fake SDK client. Call n gets `replies[n - 1]`, or the last reply when there are fewer replies than calls.
 * A reply that is a function is called, so a test can throw or wait.
 */
function fakeClient(...replies: unknown[]) {
  const calls: any[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: unknown) => {
          calls.push(params);
          const reply = replies[Math.min(calls.length, replies.length) - 1];
          return typeof reply === "function" ? (reply as () => Promise<unknown>)() : reply;
        },
      },
    },
  };
  return { client: client as never, calls };
}

function deps(client: never) {
  return { client, loadRwaList: async () => LIST };
}

const URLS = [1, 2, 3, 4, 5].map((n) => `https://www.reuters.com/business/coca-cola-${n}`);

test("getNews keeps at most 3 items", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { client, calls } = fakeClient(answer(URLS.map((url) => result(url)), URLS.map(why)));
  const { items } = await getNews("coca-cola", deps(client));
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: kept 3 of 5 reported items"]]);
  assert.deepEqual(items, [
    { title: `Title of ${URLS[0]}`, url: URLS[0], source: "reuters.com", publishedAt: "December 9, 2026", whyItMatters: `Why ${URLS[0]} matters.` },
    { title: `Title of ${URLS[1]}`, url: URLS[1], source: "reuters.com", publishedAt: "December 9, 2026", whyItMatters: `Why ${URLS[1]} matters.` },
    { title: `Title of ${URLS[2]}`, url: URLS[2], source: "reuters.com", publishedAt: "December 9, 2026", whyItMatters: `Why ${URLS[2]} matters.` },
  ]);
  assert.equal(calls.length, 1);
  const params = calls[0];
  assert.equal(params.model, "claude-opus-5-5");
  assert.deepEqual(params.betas, ["server-side-fallback-2026-07-01"]);
  assert.equal(params.fallbacks, "default");
  assert.deepEqual(params.output_config, { effort: "low" });
  assert.ok(!("tool_choice" in params));
  assert.ok(!("container" in params));
  assert.deepEqual(params.tools[0], { type: "web_search_20260318", name: "web_search", max_uses: 3 });
  assert.equal(params.tools[1].name, "report_news");
  assert.ok(!("strict" in params.tools[1]));
  assert.equal(params.tools[1].input_schema.additionalProperties, false);
  assert.deepEqual(params.tools[1].input_schema.properties.items.items.required, ["url", "whyItMatters"]);
  assert.equal(params.tools.length, 2);
  assert.equal(params.messages.length, 1);
  assert.equal(params.messages[0].role, "user");
  assert.match(JSON.stringify(params.messages[0].content), /Coca-Cola/);
  assert.match(JSON.stringify(params.messages[0].content), /KO/);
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
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: kept 1 of 5 reported items"]]);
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

test("getNews rejects an id that is not in the RWA list with NOT_FOUND and never calls Claude", async () => {
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  for (const id of ["no-such-brand", "", "__proto__", "Coca-Cola"]) {
    await assert.rejects(getNews(id, deps(client)), { code: "NOT_FOUND" }, id);
  }
  assert.equal(calls.length, 0);
});

test("getNews makes no Claude call when the RWA list fails to load", async () => {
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

test("getNews takes title, publishedAt and source from the search result, not from the model", async () => {
  const urls = ["https://www.apnews.com/article/one", "https://news.example.co.uk/two"];
  const { client } = fakeClient(
    answer(
      [result(urls[0], "AP title", null), result(urls[1], "Example title", "2 days ago")],
      urls.map((url) => ({ ...why(url), title: "Model title", source: "evil.example", publishedAt: "2020-01-01" })),
    ),
  );
  const { items } = await getNews("coca-cola", deps(client));
  assert.deepEqual(
    items.map(({ title, source, publishedAt }) => ({ title, source, publishedAt })),
    [
      { title: "AP title", source: "apnews.com", publishedAt: null },
      { title: "Example title", source: "news.example.co.uk", publishedAt: "2 days ago" },
    ],
  );
});

test("getNews drops a duplicate url and an item with no reason, removes invisible characters and cuts text to 200", async (t) => {
  t.mock.method(console, "error", () => {});
  const urls = ["https://apnews.com/a", "https://apnews.com/b", "https://apnews.com/c"];
  const long = "x".repeat(300);
  const { client } = fakeClient(
    answer(
      [result(urls[0], "\u202eLine one\u2028\u0007line\u200b two\u0007\u2029", "\u200e2 days ago\n"), result(urls[1], long), result(urls[2])],
      [why(urls[0]), { url: urls[0], whyItMatters: "Again." }, { url: urls[2], whyItMatters: " \n\t\u200b\u2028 " }, { url: urls[1], whyItMatters: `Grows\r\n${long}` }],
    ),
  );
  const { items } = await getNews("coca-cola", deps(client));
  assert.deepEqual(
    items.map(({ url, title, publishedAt, whyItMatters }) => ({ url, title, publishedAt, whyItMatters })),
    [
      { url: urls[0], title: "Line one line two", publishedAt: "2 days ago", whyItMatters: `Why ${urls[0]} matters.` },
      { url: urls[1], title: "x".repeat(200), publishedAt: "December 9, 2026", whyItMatters: `Grows ${long}`.slice(0, 200) },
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
      { url: longest, publishedAt: "December 9, 2026" },
      { url: numberAge, publishedAt: null },
    ],
  );
  assert.equal(tooLong.length, 2049);
  assert.equal(longest.length, 2048);
});

test("getNews cuts text by code points, so an emoji at the cut stays whole", async () => {
  const title = `${"x".repeat(199)}\u{1F600}tail`;
  const { client } = fakeClient(answer([result(URLS[0], title)], [{ url: URLS[0], whyItMatters: title }]));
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
    "news: kept 0 of 0 reported items",
    "news: kept 0 of 0 reported items",
    "news: kept 0 of 5 reported items",
    "news: kept 0 of 0 reported items",
    "news: kept 0 of 1 reported items",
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

test("getNews continues a pause_turn once, unchanged, and keeps results from both responses", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  process.env.NEWS_DAILY_CAP = "2";
  const paused = message("pause_turn", searched("srvtoolu_1", [result(URLS[0])]), { id: "container_1" });
  const done = message("tool_use", [...searched("srvtoolu_2", [result(URLS[1])]), report([why(URLS[1]), why(URLS[0]), why(URLS[2])])]);
  const { client, calls } = fakeClient(paused, done);
  const { items } = await getNews("coca-cola", deps(client));
  assert.deepEqual(items.map((item) => item.url), [URLS[1], URLS[0]]);
  assert.equal(calls.length, 2);
  assert.ok(!("container" in calls[0]));
  assert.equal(calls[1].container, "container_1");
  assert.equal(calls[0].messages.length, 1);
  assert.deepEqual(calls[1].messages, [calls[0].messages[0], { role: "assistant", content: paused.content }]);
  assert.deepEqual({ ...calls[1], messages: [], container: null }, { ...calls[0], messages: [], container: null });
  await assert.rejects(getNews("starbucks", deps(fakeClient(done).client)), { code: "BUSY" });
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: kept 2 of 3 reported items"]]);
});

test("getNews gives no items after a second pause_turn", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const paused = message("pause_turn", searched("srvtoolu_1", [result(URLS[0])]));
  const { client, calls } = fakeClient(paused, paused, answer([result(URLS[0])], [why(URLS[0])]));
  assert.deepEqual(await getNews("coca-cola", deps(client)), { items: [] });
  assert.equal(calls.length, 2);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news: no usable answer, stop_reason pause_turn"]]);
});

test("getNews gives no items on a refusal or another stop without the report, and caches that answer", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const secret = "SECRET-PAGE-TEXT";
  const replies = [
    message("refusal", [...searched("srvtoolu_1", [result(URLS[0])]), report([why(URLS[0])])]),
    message("max_tokens", [...searched("srvtoolu_1", [result(URLS[0])]), report([why(URLS[0])])]),
    message("end_turn", [...searched("srvtoolu_1", [result(URLS[0])]), { type: "text", text: `${secret} ${URLS[0]}` }]),
  ];
  for (const reply of replies) {
    clearCache();
    const { client, calls } = fakeClient(reply);
    assert.deepEqual(await getNews("coca-cola", deps(client)), { items: [] });
    assert.deepEqual(await getNews("coca-cola", deps(client)), { items: [] });
    assert.equal(calls.length, 1);
  }
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [
    ["news: no usable answer, stop_reason refusal"],
    ["news: no usable answer, stop_reason max_tokens"],
    ["news: no usable answer, stop_reason end_turn"],
  ]);
});

test("getNews joins concurrent calls for one brand into one Claude call", async () => {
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

test("getNews without ANTHROPIC_API_KEY throws CONFIG_MISSING and spends no budget", async () => {
  process.env.NEWS_DAILY_CAP = "1";
  delete process.env.ANTHROPIC_API_KEY;
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await assert.rejects(getNews("coca-cola", deps(client)), { code: "CONFIG_MISSING" });
  await assert.rejects(getNews("coca-cola", deps(client)), { code: "CONFIG_MISSING" });
  assert.equal(calls.length, 0);
  process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
  assert.equal((await getNews("coca-cola", deps(client))).items.length, 1);
  await assert.rejects(getNews("starbucks", deps(client)), { code: "BUSY" });
  assert.equal(calls.length, 1);
});

test("getNews checks the news budget before the ai budget, so a used-up news budget makes no Claude call and spends no ai unit", async () => {
  process.env.NEWS_DAILY_CAP = "1";
  process.env.AI_DAILY_CAP = "2";
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await getNews("coca-cola", deps(client));
  await assert.rejects(getNews("starbucks", deps(client)), { code: "BUSY" });
  assert.equal(calls.length, 1);
  assert.doesNotThrow(() => enforceBudget("ai", 2, DAY_MS));
  assert.throws(() => enforceBudget("ai", 2, DAY_MS), { code: "BUSY" });
});

test("getNews stops at a used-up ai budget", async () => {
  process.env.AI_DAILY_CAP = "1";
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await getNews("coca-cola", deps(client));
  await assert.rejects(getNews("starbucks", deps(client)), { code: "BUSY" });
  assert.equal(calls.length, 1);
});

test("getNews uses NEWS_MODEL and sends no fallbacks to a model that is not Opus", async () => {
  process.env.NEWS_MODEL = "claude-haiku-5-5";
  const { client, calls } = fakeClient(answer([result(URLS[0])], [why(URLS[0])]));
  await getNews("coca-cola", deps(client));
  assert.equal(calls[0].model, "claude-haiku-5-5");
  assert.ok(!("betas" in calls[0]));
  assert.ok(!("fallbacks" in calls[0]));
});

/**
 * Starts a local HTTP server in place of the Claude API and points the real SDK client at it through ANTHROPIC_BASE_URL,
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
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return requests;
}

function newsRequest(id: string, headers: Record<string, string>) {
  return GET(new Request(`http://localhost/api/news/${id}`, { headers }), { params: Promise.resolve({ id }) });
}

test("GET /api/news/[id] answers 200 with the items through the real SDK client", async (t) => {
  await loadRwaList({ fetch: async () => new Response(rwaList) });
  const requests = await fakeApi(t, answer([result(URLS[0], "Coca-Cola news")], [why(URLS[0])]));
  const res = await newsRequest("coca-cola", { "x-forwarded-for": "203.0.113.50" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), {
    items: [{ title: "Coca-Cola news", url: URLS[0], source: "reuters.com", publishedAt: "December 9, 2026", whyItMatters: `Why ${URLS[0]} matters.` }],
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "POST");
  assert.match(requests[0].url ?? "", /^\/v1\/messages/);
  assert.equal(requests[0].body.model, "claude-opus-5-5");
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
