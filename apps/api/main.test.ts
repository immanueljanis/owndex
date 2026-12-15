import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * Starts `apps/api/main.ts` in a child process with the database pool made, emits SIGTERM once the server listens, and
 * resolves with the exit code and the output. Around the signal it prints the status of `/health` before and after it,
 * and the exit waits for that line. The child counts the calls of `pg.Pool.prototype.end` on stdout, with the
 * `max` of each pool. Every pool connection is a stand-in client that answers each statement as if every schema step
 * were applied, so the schema steps pass and nothing reaches a network.
 */
const STOPPED_CHILD = `
import pg from "pg";
const end = pg.Pool.prototype.end;
pg.Pool.prototype.end = function (...args) {
  console.log("pool end " + this.options.max);
  return end.apply(this, args);
};
pg.Pool.prototype.connect = async () => ({ query: async () => ({ rows: [{ name: "schema_steps", id: 1e9 }] }), on() {}, off() {}, release() {} });
const { database } = await import("./packages/core/db.ts");
const { app } = await import("./apps/api/app.ts");
database();
const exit = process.exit;
let health;
process.exit = (code) => void Promise.resolve(health).finally(() => exit(code));
const log = console.log;
console.log = (...args) => {
  log(...args);
  if (!String(args[0]).startsWith("API listening")) return;
  health = (async () => {
    const before = await app.request("/health");
    process.emit("SIGTERM", "SIGTERM");
    const after = await app.request("/health");
    log("health " + before.status + " then " + after.status + " " + JSON.stringify(await after.json()));
  })();
};
await import("./apps/api/main.ts");
`;

/** A port that was free a moment ago. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/**
 * Runs `apps/api/main.ts` through `script` in a child process with `env` added and resolves with its exit code and
 * output.
 */
async function runChild(script: string, env: Record<string, string | undefined>): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, ["--conditions=react-server", "--input-type=module", "-e", script], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(await freePort()), ...env },
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
  return { code, output };
}

test("on SIGTERM the API service closes the server, then ends the database pool once, and exits with 0", { timeout: 30000 }, async () => {
  const { code, output } = await runChild(STOPPED_CHILD, { NODE_ENV: "production", DATABASE_URL: "postgres://owndex@127.0.0.1:1/owndex" });
  assert.equal(code, 0, output);
  assert.match(output, /SIGTERM: closing the API server/);
  assert.equal(output.match(/pool end 10/g)?.length, 1, output);
});

test("/health answers 200 while the API service runs and 503 { ok: false } once SIGTERM came", { timeout: 30000 }, async () => {
  const { code, output } = await runChild(STOPPED_CHILD, { NODE_ENV: "production", DATABASE_URL: "postgres://owndex@127.0.0.1:1/owndex" });
  assert.equal(code, 0, output);
  assert.match(output, /^health 200 then 503 \{"ok":false\}$/m);
});

test("the API service runs the schema steps on a pool of its own and ends it before it listens", { timeout: 30000 }, async () => {
  const { code, output } = await runChild(STOPPED_CHILD, { NODE_ENV: "production", DATABASE_URL: "postgres://owndex@127.0.0.1:1/owndex" });
  assert.equal(code, 0, output);
  assert.ok(output.indexOf("pool end 1\n") >= 0 && output.indexOf("pool end 1\n") < output.indexOf("API listening"), output);
});

test("the API service exits with 1 before it listens when the schema steps fail or DATABASE_URL is missing in production", { timeout: 30000 }, async () => {
  const unreachable = await runChild(`await import("./apps/api/main.ts");`, { NODE_ENV: "production", DATABASE_URL: `postgres://owndex@127.0.0.1:${await freePort()}/owndex` });
  assert.equal(unreachable.code, 1, unreachable.output);
  assert.match(unreachable.output, /^Schema steps failed \(ECONNREFUSED\)$/m);
  assert.doesNotMatch(unreachable.output, /API listening/);
  const missing = await runChild(`await import("./apps/api/main.ts");`, { NODE_ENV: "production", DATABASE_URL: undefined });
  assert.equal(missing.code, 1, missing.output);
  assert.match(missing.output, /^Schema steps failed \(CONFIG_MISSING\)$/m);
  assert.doesNotMatch(missing.output, /API listening/);
});
