import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { clearCache } from "./cache.ts";
import { clearRateLimits, enforceBudget } from "./rate-limit.ts";
import { getProfile } from "./profile.ts";
import type { RwaEntry } from "./rwa.ts";
import { GET } from "../../apps/api/routes/profile.ts";

const DAY_MS = 86_400_000;
const LIST: RwaEntry[] = [
  { id: "meta-platforms", symbol: "META", name: "Meta Platforms", assetType: "stock" },
  { id: "coca-cola", symbol: "KO", name: "Coca-Cola", assetType: "stock" },
  { id: "sp500", symbol: "SPY", name: "S&P 500", assetType: "etf" },
];
const META = {
  whatItDoes: "Meta runs social apps where people share photos, videos and messages.",
  products: [
    { name: "Facebook", about: "A social network for friends and groups.", slug: "facebook" },
    { name: "WhatsApp", about: "A free app for messages and calls.", slug: "whatsapp" },
    { name: "Quest", about: "Virtual reality headsets.", slug: null },
  ],
  sector: "Social media",
  howItMakesMoney: "It sells ads that businesses show to people in its apps.",
};
const PROFILE = { ...META, knownFor: ["Facebook", "WhatsApp", "Quest"] };

const saved = { COINGECKO_API_KEY: process.env.COINGECKO_API_KEY, AI_API_KEY: process.env.AI_API_KEY, AI_BASE_URL: process.env.AI_BASE_URL, PROFILE_DAILY_CAP: process.env.PROFILE_DAILY_CAP, AI_DAILY_CAP: process.env.AI_DAILY_CAP };

beforeEach(() => {
  process.env.AI_API_KEY = "test-ai-key";
  delete process.env.AI_BASE_URL;
  delete process.env.PROFILE_DAILY_CAP;
  delete process.env.AI_DAILY_CAP;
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
  return { id: "msg_test", type: "message", role: "assistant", model: "deepseek-flash", container: null, content, stop_reason: stopReason, stop_details: null, usage: { input_tokens: 10, output_tokens: 10 } };
}

function reported(input: unknown, stopReason = "tool_use") {
  return message(stopReason, [{ type: "tool_use", id: "toolu_1", name: "report_profile", input }]);
}

/** A fake SDK client. Call n gets `replies[n - 1]`, or the last reply. A reply that is a function is called. */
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

function deps(client: never) {
  return { client, loadRwaList: async () => LIST };
}

test("getProfile asks once with a forced report_profile call and answers the checked profile", async () => {
  const { client, calls } = fakeClient(reported(META));
  assert.deepEqual(await getProfile("meta-platforms", deps(client)), PROFILE);
  assert.equal(calls.length, 1);
  const params = calls[0];
  assert.equal(params.model, "deepseek-flash");
  assert.deepEqual(params.thinking, { type: "disabled" });
  assert.deepEqual(params.output_config, { effort: "low" });
  assert.deepEqual(params.tool_choice, { type: "tool", name: "report_profile" });
  assert.equal(params.tools.length, 1);
  assert.deepEqual(Object.keys(params.tools[0]).sort(), ["description", "input_schema", "name"]);
  assert.deepEqual(params.tools[0].input_schema.required, ["whatItDoes", "products", "sector", "howItMakesMoney"]);
  assert.deepEqual(params.tools[0].input_schema.properties.products.items.required, ["name", "about", "slug"]);
  assert.equal(params.messages.length, 1);
  assert.equal(params.messages[0].content, "Describe Meta Platforms (stock ticker META).");
  assert.match(params.system, /no opinion and no advice/);
  assert.ok(!("betas" in params));
});

test("getProfile names a fund as a fund", async () => {
  const { client, calls } = fakeClient(reported(META));
  await getProfile("sp500", deps(client));
  assert.equal(calls[0].messages[0].content, "Describe S&P 500 (fund ticker SPY).");
});

test("getProfile cleans and cuts every text, keeps at most 6 names without repeats, and nulls missing or wrong fields", async () => {
  const long = "w".repeat(400);
  const { client } = fakeClient(
    reported({
      whatItDoes: `‮Makes  soft​ drinks.\u0007 ${long}`,
      knownFor: ["Coca-Cola", " Sprite\n", "Coca-Cola", 5, null, " ​ ", "Fanta", "Dasani", "Minute Maid", "Powerade", "Smartwater", "x".repeat(60)],
      sector: 7,
      howItMakesMoney: " \n ",
      extra: "ignored",
    }),
  );
  const profile = await getProfile("coca-cola", deps(client));
  assert.equal(profile.whatItDoes, `Makes soft drinks. ${long}`.slice(0, 300));
  assert.deepEqual(profile.knownFor, ["Coca-Cola", "Sprite", "Fanta", "Dasani", "Minute Maid", "Powerade"]);
  assert.deepEqual(profile.products, profile.knownFor.map((name) => ({ name, about: null, slug: null })));
  assert.equal(profile.sector, null);
  assert.equal(profile.howItMakesMoney, null);
  assert.deepEqual(Object.keys(profile).sort(), ["howItMakesMoney", "knownFor", "products", "sector", "whatItDoes"]);
  const { client: listless } = fakeClient(reported({ whatItDoes: "Sells drinks.", knownFor: "Coca-Cola", products: { name: "Sprite" }, sector: "x".repeat(80) }));
  clearCache();
  assert.deepEqual(await getProfile("coca-cola", deps(listless)), { whatItDoes: "Sells drinks.", knownFor: [], products: [], sector: "x".repeat(60), howItMakesMoney: null });
});

test("getProfile keeps a product slug only in the slug format of the logo route, cuts each line, and keeps the first of a repeated name", async () => {
  const { client } = fakeClient(
    reported({
      whatItDoes: "Meta runs social apps.",
      products: [
        { name: "Instagram", about: ` Photos\nand short videos. ${"y".repeat(120)}`, slug: " Instagram " },
        { name: "Messenger", about: 5, slug: "facebook-messenger" },
        { name: "Instagram", about: "A repeat.", slug: "instagram" },
        { name: "Threads", about: "Short text posts.", slug: "threads app" },
        { name: "Quest", about: "VR headsets.", slug: 7 },
        { name: " ", about: "No name.", slug: "meta" },
        "WhatsApp",
        null,
        { name: "Horizon", about: "A virtual world.", slug: "x".repeat(65) },
        { name: "Ray-Ban Meta", about: "Smart glasses.", slug: "meta" },
        { name: "Seventh", about: "Over the limit.", slug: "seventh" },
      ],
      sector: "Social media",
      howItMakesMoney: null,
    }),
  );
  const profile = await getProfile("meta-platforms", deps(client));
  assert.deepEqual(profile.products, [
    { name: "Instagram", about: `Photos and short videos. ${"y".repeat(120)}`.slice(0, 100), slug: "instagram" },
    { name: "Messenger", about: null, slug: null },
    { name: "Threads", about: "Short text posts.", slug: null },
    { name: "Quest", about: "VR headsets.", slug: null },
    { name: "WhatsApp", about: null, slug: null },
    { name: "Horizon", about: "A virtual world.", slug: null },
  ]);
  assert.deepEqual(profile.knownFor, ["Instagram", "Messenger", "Threads", "Quest", "WhatsApp", "Horizon"]);
});

test("getProfile refuses an input that is not an object or has no whatItDoes, a refusal, a max_tokens stop and no report, with UPSTREAM_ERROR", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const answers = [
    reported("Meta makes apps."),
    reported([META]),
    reported({ ...META, whatItDoes: " ​\n " }),
    reported({ ...META, whatItDoes: 5 }),
    reported(META, "refusal"),
    reported(META, "max_tokens"),
    message("end_turn", [{ type: "text", text: JSON.stringify(META) }]),
  ];
  for (const answer of answers) {
    clearCache();
    const { client } = fakeClient(answer);
    await assert.rejects(getProfile("meta-platforms", deps(client)), { code: "UPSTREAM_ERROR" });
  }
  assert.deepEqual(log.mock.calls.map((c) => c.arguments[0]), [
    "profile: answer refused, input is not an object",
    "profile: answer refused, input is not an object",
    "profile: answer refused, whatItDoes is empty",
    "profile: answer refused, whatItDoes is empty",
    "profile: no usable answer, stop_reason refusal",
    "profile: no usable answer, stop_reason max_tokens",
    "profile: no usable answer, stop_reason end_turn",
  ]);
  assert.doesNotMatch(JSON.stringify(log.mock.calls), /Meta makes apps|Facebook/);
});

test("getProfile checks the configuration before the budget, so a missing key or a refused base URL spends nothing and calls nothing", async () => {
  process.env.PROFILE_DAILY_CAP = "1";
  const { client, calls } = fakeClient(reported(META));
  delete process.env.AI_API_KEY;
  await assert.rejects(getProfile("meta-platforms", deps(client)), { code: "CONFIG_MISSING" });
  process.env.AI_API_KEY = "test-ai-key";
  process.env.AI_BASE_URL = "http://api.example.com/anthropic";
  await assert.rejects(getProfile("meta-platforms", deps(client)), { code: "CONFIG_MISSING" });
  delete process.env.AI_BASE_URL;
  assert.equal(calls.length, 0);
  assert.deepEqual(await getProfile("meta-platforms", deps(client)), PROFILE);
  assert.equal(calls.length, 1);
});

test("getProfile spends the profile budget, then the ai budget, before the call, and a used-up budget makes no call", async () => {
  process.env.PROFILE_DAILY_CAP = "1";
  process.env.AI_DAILY_CAP = "3";
  const { client, calls } = fakeClient(reported(META));
  await getProfile("meta-platforms", deps(client));
  await assert.rejects(getProfile("coca-cola", deps(client)), { code: "BUSY" });
  assert.equal(calls.length, 1);
  await assert.doesNotReject(enforceBudget("ai", 3, DAY_MS));
  await assert.doesNotReject(enforceBudget("ai", 3, DAY_MS));
  await assert.rejects(enforceBudget("ai", 3, DAY_MS), { code: "BUSY" });
  clearRateLimits();
  process.env.PROFILE_DAILY_CAP = "5";
  process.env.AI_DAILY_CAP = "1";
  await getProfile("coca-cola", deps(client));
  await assert.rejects(getProfile("sp500", deps(client)), { code: "BUSY" });
  assert.equal(calls.length, 2);
  await assert.doesNotReject(enforceBudget("profile", 5, DAY_MS));
  await assert.doesNotReject(enforceBudget("profile", 5, DAY_MS));
  await assert.doesNotReject(enforceBudget("profile", 5, DAY_MS));
  await assert.doesNotReject(enforceBudget("profile", 5, DAY_MS));
  await assert.rejects(enforceBudget("profile", 5, DAY_MS), { code: "BUSY" });
});

test("getProfile caches a profile per brand for 7 days", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 15, 12) });
  const { client, calls } = fakeClient(reported(META));
  await getProfile("meta-platforms", deps(client));
  await getProfile("coca-cola", deps(client));
  assert.equal(calls.length, 2);
  t.mock.timers.tick(7 * DAY_MS - 1);
  assert.deepEqual(await getProfile("meta-platforms", deps(client)), PROFILE);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  await getProfile("meta-platforms", deps(client));
  assert.equal(calls.length, 3);
});

test("getProfile caches an answer without a profile for 10 minutes and does not cache a failed call", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 15, 12) });
  const log = t.mock.method(console, "error", () => {});
  const { client, calls } = fakeClient(reported({ whatItDoes: "" }));
  await assert.rejects(getProfile("meta-platforms", deps(client)), { code: "UPSTREAM_ERROR" });
  t.mock.timers.tick(10 * 60 * 1000 - 1);
  await assert.rejects(getProfile("meta-platforms", deps(client)), { code: "UPSTREAM_ERROR" });
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await assert.rejects(getProfile("meta-platforms", deps(client)), { code: "UPSTREAM_ERROR" });
  assert.equal(calls.length, 2);
  const failing = fakeClient(async () => {
    throw new Error("upstream body sk-SECRET");
  }, reported(META));
  await assert.rejects(getProfile("coca-cola", deps(failing.client)), { code: "UPSTREAM_ERROR" });
  assert.deepEqual(await getProfile("coca-cola", deps(failing.client)), PROFILE);
  assert.equal(failing.calls.length, 2);
  assert.ok(log.mock.calls.some((c) => c.arguments[0] === "profile: request failed, status none"));
  assert.doesNotMatch(JSON.stringify(log.mock.calls), /SECRET/);
});

test("getProfile joins concurrent misses for one brand into one call", async () => {
  let release = () => {};
  const { client, calls } = fakeClient(() => new Promise((resolve) => (release = () => resolve(reported(META)))));
  const both = Promise.all([getProfile("meta-platforms", deps(client)), getProfile("meta-platforms", deps(client))]);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.deepEqual(await both, [PROFILE, PROFILE]);
  assert.equal(calls.length, 1);
});

test("getProfile answers NOT_FOUND for an id that is not in the RWA list, before any check or call", async () => {
  delete process.env.AI_API_KEY;
  const { client, calls } = fakeClient(reported(META));
  for (const id of ["no-such-brand", "", "__proto__", "Meta-Platforms"]) {
    await assert.rejects(getProfile(id, deps(client)), { code: "NOT_FOUND" }, id);
  }
  assert.equal(calls.length, 0);
});

test("GET /api/profile/[id] answers 404 for an unknown id, refuses a cross-site request and limits one address to 30 calls a minute", async () => {
  const call = (id: string, ip: string, headers: Record<string, string> = {}) =>
    GET(new Request(`http://localhost/api/profile/${id}`, { headers: { "x-forwarded-for": ip, ...headers } }), { params: Promise.resolve({ id }) });
  const cross = await call("x", "203.0.113.60", { "sec-fetch-site": "cross-site" });
  assert.equal(cross.status, 403);
  delete process.env.COINGECKO_API_KEY;
  for (let i = 0; i < 30; i++) assert.notEqual((await call("x", "203.0.113.61")).status, 429);
  const limited = await call("x", "203.0.113.61");
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.code, "RATE_LIMITED");
  assert.equal(limited.headers.get("cache-control"), "no-store");
});
