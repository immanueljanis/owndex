import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findSecrets } from "./check-secrets.ts";

const SECRET = "SECRETVALUE123";
const SCRIPT = fileURLToPath(new URL("./check-secrets.ts", import.meta.url));

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "owndex-secrets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runScript(cwd: string): { status: number | null; output: string } {
  const run = spawnSync(process.execPath, ["--env-file-if-exists=.env", SCRIPT], { cwd, encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

function gitRepo(t: TestContext, files: Record<string, string>): string {
  const dir = tempDir(t);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [name, content] of Object.entries({ ".gitignore": ".env\n.next/\n", ...files })) {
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

test("findSecrets skips a binary file over 5 MB and still reads a large text file", (t) => {
  const dir = tempDir(t);
  const size = 5 * 1024 * 1024 + 16;
  const binary = join(dir, "big.bin");
  const text = join(dir, "big.txt");
  const small = join(dir, "small.bin");
  writeFileSync(binary, Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(SECRET), Buffer.alloc(size)]));
  writeFileSync(text, Buffer.concat([Buffer.alloc(size, "a"), Buffer.from(SECRET)]));
  writeFileSync(small, Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(SECRET)]));
  assert.deepEqual(findSecrets([SECRET], [binary, text, small]), [text, small]);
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

test("the script searches the client build output", (t) => {
  const dir = gitRepo(t, { ".env": `API_KEY=${SECRET}\n`, ".next/static/chunks/app.js": `var k="${SECRET}"` });
  const run = runScript(dir);
  assert.equal(run.status, 1);
  assert.match(run.output, /app\.js/);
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

test("the script passes and says it checked nothing when .env is absent", (t) => {
  const dir = gitRepo(t, { "clean.txt": "ok\n" });
  const run = runScript(dir);
  assert.equal(run.status, 0);
  assert.match(run.output, /no \.env values to check/);
});
