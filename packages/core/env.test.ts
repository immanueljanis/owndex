import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { AppError } from "./http.ts";
import { intEnv, optionalEnv, requireEnv } from "./env.ts";

test("intEnv returns a positive integer and falls back otherwise", (t) => {
  t.after(() => {
    delete process.env.OWNDEX_TEST_VAR;
  });
  delete process.env.OWNDEX_TEST_VAR;
  assert.equal(intEnv("OWNDEX_TEST_VAR", 400), 400);
  for (const bad of ["", "abc", "0", "-5", "1.5"]) {
    process.env.OWNDEX_TEST_VAR = bad;
    assert.equal(intEnv("OWNDEX_TEST_VAR", 400), 400, bad);
  }
  process.env.OWNDEX_TEST_VAR = "2";
  assert.equal(intEnv("OWNDEX_TEST_VAR", 400), 2);
});

test("requireEnv names the missing variable", (t) => {
  const saved = process.env.COINGECKO_API_KEY;
  t.after(() => {
    if (saved === undefined) delete process.env.COINGECKO_API_KEY;
    else process.env.COINGECKO_API_KEY = saved;
  });
  delete process.env.COINGECKO_API_KEY;
  assert.throws(
    () => requireEnv("COINGECKO_API_KEY"),
    (err) => err instanceof AppError && err.code === "CONFIG_MISSING" && err.message.includes("COINGECKO_API_KEY"),
  );
});

test("requireEnv returns the value and rejects an empty one", (t) => {
  t.after(() => {
    delete process.env.OWNDEX_TEST_VAR;
  });
  process.env.OWNDEX_TEST_VAR = "value";
  assert.equal(requireEnv("OWNDEX_TEST_VAR"), "value");
  process.env.OWNDEX_TEST_VAR = "";
  assert.throws(() => requireEnv("OWNDEX_TEST_VAR"), AppError);
});

test("optionalEnv returns undefined when unset or empty", (t) => {
  t.after(() => {
    delete process.env.OWNDEX_TEST_VAR;
  });
  delete process.env.OWNDEX_TEST_VAR;
  assert.equal(optionalEnv("OWNDEX_TEST_VAR"), undefined);
  process.env.OWNDEX_TEST_VAR = "";
  assert.equal(optionalEnv("OWNDEX_TEST_VAR"), undefined);
  process.env.OWNDEX_TEST_VAR = "value";
  assert.equal(optionalEnv("OWNDEX_TEST_VAR"), "value");
});

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ENV_FILE = join(ROOT, "packages", "core", "env.ts");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => join(dir, name));
}

test("no file in lib/ or app/ except lib/env.ts reads process.env", () => {
  const readsEnv = /\bprocess\s*\.\s*env\b|\bprocess\s*\[\s*["'`]env["'`]\s*\]/;
  const offenders = [
    join(ROOT, "packages", "core"),
    join(ROOT, "apps", "api"),
    join(ROOT, "apps", "web", "lib"),
    join(ROOT, "apps", "web", "app"),
  ]
    .flatMap(sourceFiles)
    .filter((file) => file !== ENV_FILE && readsEnv.test(readFileSync(file, "utf8")))
    .map((file) => relative(ROOT, file));
  assert.deepEqual(offenders, []);
});

test("lib/env.ts imports server-only", () => {
  assert.match(readFileSync(ENV_FILE, "utf8"), /^import "server-only";$/m);
});
