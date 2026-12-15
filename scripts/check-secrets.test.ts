import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { aiClient } from "@owndex/core/ai.ts";
import { PUBLIC_DEFAULTS, PUBLIC_ENV_KEYS, findSecrets, secretValues } from "./check-secrets.ts";

const SECRET = "SECRETVALUE123";
const SCRIPT = fileURLToPath(new URL("./check-secrets.ts", import.meta.url));

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "owndex-secrets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runScript(cwd: string, script = SCRIPT): { status: number | null; output: string } {
  const run = spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

function gitRepo(t: TestContext, files: Record<string, string>): string {
  const dir = tempDir(t);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [name, content] of Object.entries({ ".gitignore": ".env*\napps/web/.next/\n", ...files })) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

test("findSecrets reports the file and not the value", (t) => {
  const dir = tempDir(t);
  const leaky = join(dir, "leaky.txt");
  const clean = join(dir, "clean.txt");
  writeFileSync(leaky, `key=${SECRET}\n`);
  writeFileSync(clean, "nothing here\n");
  const found = findSecrets([SECRET], [leaky, clean]);
  assert.deepEqual(found, [leaky]);
  assert.ok(!JSON.stringify(found).includes(SECRET));
});

test("findSecrets ignores short values", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "short.txt");
  writeFileSync(file, "abc abcdefg 1234567\n");
  assert.deepEqual(findSecrets(["abc", "abcdefg", "1234567", ""], [file]), []);
});

test("findSecrets skips a missing path and a directory", (t) => {
  const dir = tempDir(t);
  assert.deepEqual(findSecrets([SECRET], [join(dir, "gone.txt"), dir]), []);
});

test("findSecrets reads large and binary files too", (t) => {
  const dir = tempDir(t);
  const size = 5 * 1024 * 1024 + 16;
  const binary = join(dir, "big.bin");
  const text = join(dir, "big.txt");
  const small = join(dir, "small.bin");
  writeFileSync(binary, Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(SECRET), Buffer.alloc(size)]));
  writeFileSync(text, Buffer.concat([Buffer.alloc(size, "a"), Buffer.from(SECRET)]));
  writeFileSync(small, Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(SECRET)]));
  assert.deepEqual(findSecrets([SECRET], [binary, text, small]), [binary, text, small]);
});

test("findSecrets finds a value stored as UTF-16LE", (t) => {
  const dir = tempDir(t);
  const wide = join(dir, "wide.txt");
  const plain = join(dir, "plain.txt");
  writeFileSync(wide, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`key=${SECRET}`, "utf16le")]));
  writeFileSync(plain, "nothing here\n");
  assert.deepEqual(findSecrets([SECRET], [wide, plain]), [wide]);
});

test("findSecrets skips a symlink", (t) => {
  const dir = tempDir(t);
  const target = join(dir, "target.txt");
  const link = join(dir, "link.txt");
  writeFileSync(target, `${SECRET}\n`);
  try {
    symlinkSync(target, link, "file");
  } catch (err) {
    t.skip(`cannot create a file symlink here: ${(err as Error).message}`);
    return;
  }
  assert.deepEqual(findSecrets([SECRET], [link, target]), [target]);
});

test("secretValues skips NEXT_PUBLIC_ keys and the explicit public keys", () => {
  const env = {
    NEXT_PUBLIC_PRIVY_APP_ID: "privy-app-id-123",
    DETECT_MODEL: "deepseek-flash",
    APP_ORIGIN: "https://owndex.app",
    FEE_PAYER_MAX_LOSS_LAMPORTS: "5000000",
    BASE_URL: "http://localhost:3000",
    NEWS_MODEL: "deepseek-flash",
    ASK_MODEL: "deepseek-v4-pro",
    ASK_DAILY_CAP: "500000000",
  };
  assert.deepEqual(secretValues(env), []);
  assert.ok(PUBLIC_ENV_KEYS.includes("DETECT_MODEL"));
  assert.ok(PUBLIC_ENV_KEYS.includes("NEWS_MODEL"));
  assert.ok(PUBLIC_ENV_KEYS.includes("NEWS_DAILY_CAP"));
  assert.ok(PUBLIC_ENV_KEYS.includes("ASK_MODEL"));
  assert.ok(PUBLIC_ENV_KEYS.includes("ASK_DAILY_CAP"));
});

test("secretValues checks an AI_BASE_URL and skips only the exact default URL", () => {
  assert.ok(!PUBLIC_ENV_KEYS.includes("AI_BASE_URL"));
  assert.deepEqual(secretValues({ AI_BASE_URL: "https://api.deepseek.com/anthropic" }), []);
  const gateways = ["https://gateway.example.test/v1/tok-abcdef123/anthropic", "https://api.deepseek.com/anthropic/", "https://api.deepseek.com"];
  for (const url of gateways) assert.deepEqual(secretValues({ AI_BASE_URL: url }), [url], url);
});

test("the public default of AI_BASE_URL is the default base URL of aiClient", (t) => {
  const saved = { AI_API_KEY: process.env.AI_API_KEY, AI_BASE_URL: process.env.AI_BASE_URL };
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.AI_API_KEY = "test-ai-key";
  delete process.env.AI_BASE_URL;
  assert.equal(PUBLIC_DEFAULTS.AI_BASE_URL, aiClient().baseURL);
});

const SECRET_KEYS = ["COINGECKO_API_KEY", "AI_API_KEY", "AI_BASE_URL", "FEE_PAYER_SECRET_KEY", "SOLANA_RPC_URL", "JUPITER_API_KEY", "DATABASE_URL"];

test("every variable of .env.example is a secret key, a NEXT_PUBLIC_ key or a listed public key", () => {
  const example = parseEnv(readFileSync(new URL("../.env.example", import.meta.url), "utf8"));
  const names = Object.keys(example);
  assert.ok(names.length > 15);
  const unclassified = names.filter((name) => !SECRET_KEYS.includes(name) && !name.startsWith("NEXT_PUBLIC_") && !PUBLIC_ENV_KEYS.includes(name));
  assert.deepEqual(unclassified, []);
  const stale = PUBLIC_ENV_KEYS.filter((name) => !names.includes(name));
  assert.deepEqual(stale, []);
});

test("secretValues keeps API keys, the RPC URL and any new key", () => {
  const env = {
    COINGECKO_API_KEY: "cg-key-value-1",
    SOLANA_RPC_URL: "https://rpc.example.test/?api-key=abcdef",
    FOO_TOKEN: "foo-token-value",
    NEXT_PUBLIC_PRIVY_APP_ID: "privy-app-id-123",
    DETECT_MODEL: "deepseek-flash",
  };
  assert.deepEqual(secretValues(env), ["cg-key-value-1", "https://rpc.example.test/?api-key=abcdef", "foo-token-value"]);
});

test("secretValues drops short and missing values", () => {
  assert.deepEqual(secretValues({ SHORT_KEY: "abc", EMPTY_KEY: "", UNSET_KEY: undefined }), []);
});

test("the script exits 1, names the file and never prints the value", (t) => {
  const dir = gitRepo(t, { ".env": `API_KEY=${SECRET}\n`, "leak.txt": `copied ${SECRET}\n`, "clean.txt": "ok\n" });
  const run = runScript(dir);
  assert.equal(run.status, 1);
  assert.match(run.output, /leak\.txt/);
  assert.doesNotMatch(run.output, /clean\.txt/);
  assert.ok(!run.output.includes(SECRET));
  assert.ok(!run.output.includes("SECRETVALUE"));
});

test("the script runs and reports when it is started through a directory link", (t) => {
  const link = join(tempDir(t), "scripts-link");
  try {
    symlinkSync(dirname(SCRIPT), link, "junction");
  } catch (err) {
    t.skip(`cannot create a directory link here: ${(err as Error).message}`);
    return;
  }
  const linked = join(link, "check-secrets.ts");
  const clean = runScript(gitRepo(t, { ".env": `API_KEY=${SECRET}\n`, "clean.txt": "ok\n" }), linked);
  assert.equal(clean.status, 0);
  assert.equal(clean.output.trim(), "secrets: 0 matches");
  const leaky = runScript(gitRepo(t, { ".env": `API_KEY=${SECRET}\n`, "leak.txt": `${SECRET}\n` }), linked);
  assert.equal(leaky.status, 1);
  assert.match(leaky.output, /^leak\.txt$/m);
});

test("the script searches the client build output", (t) => {
  const dir = gitRepo(t, { ".env": `API_KEY=${SECRET}\n`, "apps/web/.next/static/chunks/app.js": `var k="${SECRET}"` });
  const run = runScript(dir);
  assert.equal(run.status, 1);
  assert.match(run.output, /app\.js/);
  assert.ok(!run.output.includes(SECRET));
});

test("the script reads values from .env.local, .env.production and .env.production.local", (t) => {
  for (const name of [".env.local", ".env.production", ".env.production.local"]) {
    const dir = gitRepo(t, { [name]: `API_KEY=${SECRET}\n`, "leak.txt": `${SECRET}\n` });
    const run = runScript(dir);
    assert.equal(run.status, 1, name);
    assert.match(run.output, /^leak\.txt$/m, name);
    assert.ok(!run.output.includes(SECRET), name);
  }
});

test("the script searches the server-rendered pages in the build output", (t) => {
  const dir = gitRepo(t, { ".env": `API_KEY=${SECRET}\n`, "apps/web/.next/server/app/index.html": `<p>${SECRET}</p>` });
  const run = runScript(dir);
  assert.equal(run.status, 1);
  assert.match(run.output, /index\.html/);
  assert.ok(!run.output.includes(SECRET));
});

test("the script reports a .env file that git does not ignore", (t) => {
  const dir = gitRepo(t, { ".gitignore": "", ".env": `API_KEY=${SECRET}\n` });
  const run = runScript(dir);
  assert.equal(run.status, 1);
  assert.match(run.output, /^\.env$/m);
  assert.ok(!run.output.includes(SECRET));
});

test("the script prints secrets: 0 matches when no file holds a value", (t) => {
  const dir = gitRepo(t, { ".env": `API_KEY=${SECRET}\n`, "clean.txt": "ok\n" });
  const run = runScript(dir);
  assert.equal(run.status, 0);
  assert.equal(run.output.trim(), "secrets: 0 matches");
});

test("the script does not flag a public key value that a tracked file holds", (t) => {
  const dir = gitRepo(t, {
    ".env": `API_KEY=${SECRET}\nDETECT_MODEL=deepseek-flash\nNEXT_PUBLIC_PRIVY_APP_ID=privy-app-id-123\n`,
    "code.ts": "const model = \"deepseek-flash\"; const app = \"privy-app-id-123\";\n",
  });
  const run = runScript(dir);
  assert.equal(run.status, 0);
  assert.equal(run.output.trim(), "secrets: 0 matches");
});

test("the script still flags a secret key next to public keys", (t) => {
  const dir = gitRepo(t, {
    ".env": `API_KEY=${SECRET}\nDETECT_MODEL=deepseek-flash\n`,
    "leak.txt": `${SECRET}\n`,
    "code.ts": "const model = \"deepseek-flash\";\n",
  });
  const run = runScript(dir);
  assert.equal(run.status, 1);
  assert.match(run.output, /^leak\.txt$/m);
  assert.doesNotMatch(run.output, /code\.ts/);
});

test("the script passes and says it checked nothing when .env is absent", (t) => {
  const dir = gitRepo(t, { "clean.txt": "ok\n" });
  const run = runScript(dir);
  assert.equal(run.status, 0);
  assert.match(run.output, /no \.env values to check/);
});
