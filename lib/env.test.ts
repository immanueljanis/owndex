import { test } from "node:test";
import assert from "node:assert/strict";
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
