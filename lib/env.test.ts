import { test } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "./http.ts";
import { optionalEnv, requireEnv } from "./env.ts";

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
