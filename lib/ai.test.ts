import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders, type RequestListener, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { clearRateLimits, enforceBudget } from "./rate-limit.ts";
import { aiClient, cleanText, createMessage, spendAiBudget } from "./ai.ts";

const DAY_MS = 86_400_000;
const ERROR_BODY = { type: "error", error: { type: "overloaded_error", message: "generation failed SECRET" }, usage: { input_tokens: 10, output_tokens: 0 } };
const HI = { model: "deepseek-flash", max_tokens: 1, messages: [{ role: "user" as const, content: "Hi" }] };

/**
 * True when the parameters of `createMessage` accept `Field`. The compiler checks the constant below, so a request
 * type that accepts the beta fields `betas` and `fallbacks`, or Anthropic-only fields such as `container`,
 * `service_tier` and `speed`, fails `tsc`.
 */
type Accepts<Field extends string> = Field extends keyof Parameters<typeof createMessage>[1] ? true : false;
const ACCEPTED: [Accepts<"betas">, Accepts<"fallbacks">, Accepts<"container">, Accepts<"service_tier">, Accepts<"speed">, Accepts<"thinking">] = [
  false,
  false,
  false,
  false,
  false,
  true,
];
const saved = {
  TEST_ROUTE_CAP: process.env.TEST_ROUTE_CAP,
  AI_DAILY_CAP: process.env.AI_DAILY_CAP,
  AI_API_KEY: process.env.AI_API_KEY,
  AI_BASE_URL: process.env.AI_BASE_URL,
  ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
};

beforeEach(() => {
  delete process.env.TEST_ROUTE_CAP;
  delete process.env.AI_DAILY_CAP;
  delete process.env.AI_API_KEY;
  delete process.env.AI_BASE_URL;
  delete process.env.ANTHROPIC_BASE_URL;
  clearRateLimits();
});

after(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  clearRateLimits();
});

/**
 * Starts a local HTTP server that answers with `handler`, stops it after the test, and returns its origin.
 */
async function serve(t: { after(fn: () => void): void }, handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function upstreamError(res: ServerResponse): void {
  res.writeHead(500, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "fake upstream" } }));
}

test("aiClient sends to the DeepSeek endpoint when AI_BASE_URL is unset or empty, whatever ANTHROPIC_BASE_URL holds", () => {
  process.env.AI_API_KEY = "test-ai-key";
  process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9";
  const client = aiClient();
  assert.equal(client.baseURL, "https://api.deepseek.com/anthropic");
  assert.equal(client.apiKey, "test-ai-key");
  assert.equal(client.maxRetries, 0);
  process.env.AI_BASE_URL = "";
  assert.equal(aiClient().baseURL, "https://api.deepseek.com/anthropic");
});

test("aiClient sends to AI_BASE_URL when it is set", () => {
  process.env.AI_API_KEY = "test-ai-key";
  process.env.AI_BASE_URL = "http://127.0.0.1:9/anthropic";
  assert.equal(aiClient().baseURL, "http://127.0.0.1:9/anthropic");
});

test("aiClient refuses an AI_BASE_URL without https, except on localhost and 127.0.0.1, with CONFIG_MISSING", () => {
  process.env.AI_API_KEY = "test-ai-key";
  for (const url of ["http://api.deepseek.com/anthropic", "http://10.0.0.5:8080", "http://localhost.example.com", "ftp://localhost/x", "api.deepseek.com/anthropic", "not a url"]) {
    process.env.AI_BASE_URL = url;
    assert.throws(() => aiClient(), { code: "CONFIG_MISSING", message: "AI_BASE_URL must use https" }, url);
  }
  for (const url of ["https://gateway.example.com/anthropic", "http://localhost:8080/anthropic", "http://127.0.0.1:9"]) {
    process.env.AI_BASE_URL = url;
    assert.equal(aiClient().baseURL, url);
  }
});

test("aiClient sends the key in x-api-key and sends no Authorization header", async (t) => {
  const seen: IncomingHttpHeaders[] = [];
  process.env.AI_API_KEY = "test-ai-key";
  process.env.AI_BASE_URL = await serve(t, (req, res) => {
    seen.push(req.headers);
    req.resume();
    upstreamError(res);
  });
  const request = createMessage(aiClient(), HI, 5000);
  await assert.rejects(request, { status: 500 });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]["x-api-key"], "test-ai-key");
  assert.ok(!("authorization" in seen[0]));
});

test("aiClient refuses a redirect, so a server of another origin never gets the key", async (t) => {
  const seen: IncomingHttpHeaders[] = [];
  const other = await serve(t, (req, res) => {
    seen.push(req.headers);
    req.resume();
    upstreamError(res);
  });
  let redirects = 0;
  process.env.AI_API_KEY = "test-ai-key";
  process.env.AI_BASE_URL = await serve(t, (req, res) => {
    redirects++;
    req.resume();
    res.writeHead(307, { location: `${other}/v1/messages` });
    res.end();
  });
  await assert.rejects(createMessage(aiClient(), HI, 5000));
  assert.equal(redirects, 1);
  assert.deepEqual(seen, []);
});

test("createMessage uses the non-beta Messages API with the timeout of the caller, and its parameters have no Anthropic-only fields", async () => {
  assert.deepEqual(ACCEPTED, [false, false, false, false, false, true]);
  const seen: unknown[][] = [];
  const message = { type: "message", content: [] };
  const client = { messages: { create: async (...args: unknown[]) => (seen.push(args), message) } };
  assert.equal(await createMessage(client as never, HI, 1234), message);
  assert.equal(seen.length, 1);
  const [params, options] = seen[0] as [unknown, { timeout: number; signal: AbortSignal }];
  assert.equal(params, HI);
  assert.deepEqual(Object.keys(options).sort(), ["signal", "timeout"]);
  assert.equal(options.timeout, 1234);
  assert.ok(options.signal instanceof AbortSignal && !options.signal.aborted);
});

test("createMessage refuses a 200 answer with an error body through the real SDK client", async (t) => {
  process.env.AI_API_KEY = "test-ai-key";
  process.env.AI_BASE_URL = await serve(t, (req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(ERROR_BODY));
  });
  await assert.rejects(createMessage(aiClient(), HI, 5000), { status: 200 });
});

test("createMessage refuses a body that is not a message with a list of content blocks", async () => {
  const bodies = [ERROR_BODY, null, "text", [], { content: [] }, { type: "message" }, { type: "message", content: "text" }, { type: "message", content: [null] }, { type: "message", content: ["text"] }];
  for (const body of bodies) {
    const client = { messages: { create: async () => body } };
    await assert.rejects(createMessage(client as never, HI, 1000), { status: 200 }, JSON.stringify(body));
  }
});

test("createMessage stops near its timeout when the headers and a blank line come at once and the body comes late", async (t) => {
  let late: NodeJS.Timeout | undefined;
  t.after(() => clearTimeout(late));
  process.env.AI_API_KEY = "test-ai-key";
  process.env.AI_BASE_URL = await serve(t, (req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.write("\n");
    late = setTimeout(() => res.end(JSON.stringify({ type: "message", role: "assistant", content: [], stop_reason: "end_turn" })), 2000);
  });
  const start = performance.now();
  await assert.rejects(createMessage(aiClient(), HI, 200));
  const elapsed = performance.now() - start;
  assert.ok(elapsed >= 150 && elapsed < 1000, `stopped after ${Math.round(elapsed)} ms`);
});

test("aiClient without AI_API_KEY throws CONFIG_MISSING", () => {
  assert.throws(() => aiClient(), { code: "CONFIG_MISSING", message: "Missing environment variable AI_API_KEY" });
  process.env.AI_API_KEY = "";
  assert.throws(() => aiClient(), { code: "CONFIG_MISSING" });
});

test("cleanText turns a run of control or line break characters into one space", () => {
  assert.equal(cleanText("a\nb", 100), "a b");
  assert.equal(cleanText("a\r\n\r\nb\tc", 100), "a b c");
  assert.equal(cleanText("one two three\u0007four", 100), "one two three four");
  assert.equal(cleanText("a\u0000\u0001\u001f\u007f\u009fb", 100), "a b");
});

test("cleanText removes format characters without leaving a space", () => {
  assert.equal(cleanText("‮Coca​-Cola­⁦", 100), "Coca-Cola");
  assert.equal(cleanText("a\n​\nb", 100), "a b");
});

test("cleanText collapses every whitespace run into one space", () => {
  assert.equal(cleanText("a  b", 100), "a b");
  assert.equal(cleanText("one\u2028 line", 100), "one line");
  assert.equal(cleanText("a \n \t\u00a0 b\u2003c", 100), "a b c");
  assert.equal(cleanText("a \u200b b", 100), "a b");
});

test("cleanText removes the whole Unicode tag block", () => {
  const tags = Array.from({ length: 0x80 }, (_, i) => String.fromCodePoint(0xe0000 + i)).join("");
  assert.equal(cleanText(`ig${tags}nore`, 100), "ignore");
});

test("cleanText trims and cuts by code points", () => {
  assert.equal(cleanText(" \n\t​  ", 100), "");
  assert.equal(cleanText("  hello \n", 100), "hello");
  const cut = cleanText(`${"x".repeat(4)}\u{1F600}tail`, 5);
  assert.equal(cut, `xxxx\u{1F600}`);
  assert.ok(cut.isWellFormed());
});

test("spendAiBudget spends the route unit first, then one ai unit", async () => {
  process.env.TEST_ROUTE_CAP = "2";
  process.env.AI_DAILY_CAP = "3";
  await spendAiBudget("test-route", "TEST_ROUTE_CAP", 9);
  await spendAiBudget("test-route", "TEST_ROUTE_CAP", 9);
  await assert.rejects(spendAiBudget("test-route", "TEST_ROUTE_CAP", 9), { code: "BUSY" });
  await assert.doesNotReject(enforceBudget("ai", 3, DAY_MS));
  await assert.rejects(enforceBudget("ai", 3, DAY_MS), { code: "BUSY" });
});

test("spendAiBudget with a used-up route budget spends no ai unit", async () => {
  process.env.TEST_ROUTE_CAP = "1";
  process.env.AI_DAILY_CAP = "2";
  await spendAiBudget("test-route", "TEST_ROUTE_CAP", 9);
  await assert.rejects(spendAiBudget("test-route", "TEST_ROUTE_CAP", 9), { code: "BUSY" });
  await assert.doesNotReject(enforceBudget("ai", 2, DAY_MS));
  await assert.rejects(enforceBudget("ai", 2, DAY_MS), { code: "BUSY" });
});

test("spendAiBudget with a used-up ai budget throws BUSY and spends no route unit", async () => {
  process.env.TEST_ROUTE_CAP = "5";
  process.env.AI_DAILY_CAP = "1";
  await spendAiBudget("test-route", "TEST_ROUTE_CAP", 9);
  await assert.rejects(spendAiBudget("test-route", "TEST_ROUTE_CAP", 9), { code: "BUSY" });
  for (let i = 0; i < 4; i++) await assert.doesNotReject(enforceBudget("test-route", 5, DAY_MS));
  await assert.rejects(enforceBudget("test-route", 5, DAY_MS), { code: "BUSY" });
});

test("spendAiBudget uses the default route cap and the default ai cap of 2000 when the variables are unset", async () => {
  await spendAiBudget("test-route", "TEST_ROUTE_CAP", 1);
  await assert.rejects(spendAiBudget("test-route", "TEST_ROUTE_CAP", 1), { code: "BUSY" });
  for (let i = 0; i < 1999; i++) await assert.doesNotReject(enforceBudget("ai", 2000, DAY_MS));
  await assert.rejects(enforceBudget("ai", 2000, DAY_MS), { code: "BUSY" });
});

test("spendAiBudget without a route spends only the ai unit", async () => {
  process.env.AI_DAILY_CAP = "2";
  await spendAiBudget();
  await spendAiBudget();
  await assert.rejects(spendAiBudget(), { code: "BUSY" });
});
