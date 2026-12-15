import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiArgs } from "./dev.ts";
import { loadDotEnv, nextArgs } from "./next.ts";

test("no child of npm run dev, build or start gets an --env-file flag, which Next would put into NODE_OPTIONS", () => {
  for (const args of [nextArgs("dev"), nextArgs("build"), nextArgs("start", ["-p", "3100"]), apiArgs()]) {
    assert.equal(args.some((arg) => arg.startsWith("--env-file")), false, args.join(" "));
  }
  assert.deepEqual(nextArgs("start", ["-p", "3100"]), ["node_modules/next/dist/bin/next", "start", "apps/web", "-p", "3100"]);
});

test("loadDotEnv reads a .env file into the environment, keeps a value the shell set, and skips a missing file", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "owndex-env-"));
  const file = join(dir, ".env");
  writeFileSync(file, "OWNDEX_TEST_A=from-file\nOWNDEX_TEST_B=from-file\n");
  process.env.OWNDEX_TEST_B = "from-shell";
  t.after(() => {
    delete process.env.OWNDEX_TEST_A;
    delete process.env.OWNDEX_TEST_B;
  });
  loadDotEnv(file);
  assert.equal(process.env.OWNDEX_TEST_A, "from-file");
  assert.equal(process.env.OWNDEX_TEST_B, "from-shell");
  loadDotEnv(join(dir, "missing.env"));
});
