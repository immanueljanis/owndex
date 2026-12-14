import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECKS, judge, launchState, main, type Reply } from "./smoke.ts";

function find(name: string) {
  const found = CHECKS.find((check) => check.name === name);
  assert.ok(found, `no check named ${name}`);
  return found;
}

function good(body: object): Reply {
  return { status: 200, cacheControl: "no-store", body: { ...body, attribution: "Data by CoinGecko API" } };
}

const SEARCH_OK = { results: [{ id: "coca-cola" }, { id: "coca-cola-hbc" }] };

test("the checks call the five routes in order with the agreed arguments", () => {
  assert.deepEqual(
    CHECKS.map((check) => [check.name, check.path]),
    [
      ["search", "/api/search?q=coca"],
      ["brand coca-cola", "/api/brand/coca-cola"],
      ["brand starbucks", "/api/brand/starbucks"],
      ["best coca-cola", "/api/best/coca-cola?usd=5"],
      ["wallet", "/api/wallet/E9LBfA9FkqXnNF86WqN4fQJmDNUEevJruvGUJ1tPDA8E"],
    ],
  );
});

test("judge accepts a 200 reply with no-store, attribution and the expected body", () => {
  assert.deepEqual(judge(find("search"), good(SEARCH_OK)), []);
});

test("judge names the status and the error code of a failed reply, and nothing else", () => {
  const reply: Reply = { status: 502, cacheControl: "no-store", body: { error: { code: "UPSTREAM_ERROR", message: "x" } } };
  assert.deepEqual(judge(find("search"), reply), ["status is 502 (UPSTREAM_ERROR), not 200"]);
});

test("judge refuses a status that is not 200 even when the body looks right", () => {
  const reply: Reply = { ...good(SEARCH_OK), status: 304 };
  assert.deepEqual(judge(find("search"), reply), ["status is 304, not 200"]);
});

test("judge reports a Cache-Control value that is not no-store, or a missing one, without printing it", () => {
  for (const cacheControl of ["public, max-age=60", null]) {
    const failures = judge(find("search"), { ...good(SEARCH_OK), cacheControl });
    assert.deepEqual(failures, ["cache-control is not no-store"]);
  }
});

test("judge reports a missing or wrong attribution", () => {
  for (const attribution of [undefined, "Data by someone"]) {
    const reply: Reply = { status: 200, cacheControl: "no-store", body: { ...SEARCH_OK, attribution } };
    assert.deepEqual(judge(find("search"), reply), ['attribution is not "Data by CoinGecko API"']);
  }
});

test("judge lists every broken rule of one reply", () => {
  const reply: Reply = { status: 200, cacheControl: null, body: { results: [] } };
  assert.equal(judge(find("search"), reply).length, 3);
});

test("judge reports a reply whose body is not an object", () => {
  const reply: Reply = { status: 200, cacheControl: "no-store", body: null };
  assert.equal(judge(find("brand coca-cola"), reply).length, 2);
});

const EXPECTATIONS: Array<[string, object, object]> = [
  ["search", SEARCH_OK, { results: [{ id: "coca-cola-hbc" }] }],
  ["brand coca-cola", { tradable: true }, { tradable: false }],
  ["brand starbucks", { tradable: false }, { tradable: true }],
  ["best coca-cola", { best: { coinId: "x" } }, { best: null }],
  ["wallet", { holdings: [{ symbol: "SPYX" }] }, { holdings: [] }],
];

for (const [name, passing, failing] of EXPECTATIONS) {
  test(`${name}: the body expectation passes a matching body and fails a different valid one`, () => {
    assert.deepEqual(judge(find(name), good(passing)), []);
    assert.equal(judge(find(name), good(failing)).length, 1);
  });
}

test("search needs an empty result list to fail, not only a missing id", () => {
  assert.equal(judge(find("search"), good({ results: [] })).length, 1);
});

test("show prints key fields and survives an odd body", () => {
  for (const check of CHECKS) {
    assert.equal(typeof check.show({}), "string");
    assert.equal(typeof check.show(null), "string");
  }
});

const PASSING: Record<string, object> = {
  search: SEARCH_OK,
  "brand coca-cola": { tradable: true },
  "brand starbucks": { tradable: false },
  "best coca-cola": { best: { coinId: "x" } },
  wallet: { holdings: [{ symbol: "SPYX" }] },
};

const HOST = "http://smoke-host.test";

function reply200(name: string, body: object = PASSING[name]): Response {
  return new Response(JSON.stringify({ ...body, attribution: "Data by CoinGecko API" }), {
    status: 200,
    headers: { "cache-control": "no-store" },
  });
}

function serve(overrides: Record<string, () => Response> = {}): typeof fetch {
  return (async (url: string) => {
    const check = CHECKS.find((candidate) => url === `${HOST}${candidate.path}`);
    assert.ok(check, `unexpected url ${url}`);
    return (overrides[check.name] ?? (() => reply200(check.name)))();
  }) as typeof fetch;
}

async function run(fetchImpl: typeof fetch): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await main({ baseUrl: `${HOST}/`, fetch: fetchImpl, log: (line) => lines.push(line) });
  return { code, lines };
}

test("main returns 0 when every check passes, and never prints the base URL", async () => {
  const { code, lines } = await run(serve());
  assert.equal(code, 0);
  assert.equal(lines.filter((line) => line.startsWith("PASS ")).length, 5);
  assert.equal(lines.at(-1), "smoke: 5/5 passed");
  assert.ok(lines.every((line) => !line.includes("smoke-host")));
});

test("main returns 1 when one check fails and names the broken rule", async () => {
  const { code, lines } = await run(serve({ "brand starbucks": () => reply200("brand starbucks", { tradable: true }) }));
  assert.equal(code, 1);
  assert.ok(lines.includes("  - tradable is not false"));
  assert.equal(lines.at(-1), "smoke: 4/5 passed");
});

test("main returns 1 when a request throws, with fixed text and without the error message", async () => {
  const { code, lines } = await run(
    serve({
      wallet: () => {
        throw new Error("connect ECONNREFUSED secret-detail");
      },
    }),
  );
  assert.equal(code, 1);
  assert.ok(lines.includes("FAIL wallet: the request failed or timed out"));
  assert.ok(lines.every((line) => !line.includes("secret-detail")));
});

test("launchState runs the checks when Node reports the file as the entry, and skips an import", () => {
  assert.equal(launchState(true, "/repo/scripts/smoke.ts", "/repo/scripts/smoke.ts"), "run");
  assert.equal(launchState(false, "/repo/scripts/smoke.test.ts", "/repo/scripts/smoke.ts"), "skip");
});

test("launchState reports an old Node only when the file is the entry and import.meta.main is missing", () => {
  assert.equal(launchState(undefined, "/repo/scripts/smoke.ts", "/repo/scripts/smoke.ts"), "unsupported");
  assert.equal(launchState(undefined, "/repo/scripts/smoke.test.ts", "/repo/scripts/smoke.ts"), "skip");
  assert.equal(launchState(undefined, undefined, "/repo/scripts/smoke.ts"), "skip");
});
