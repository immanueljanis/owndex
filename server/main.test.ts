import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Starts `server/main.ts` in a child process with the database pool made, emits SIGTERM once the server listens, and
 * resolves with the exit code and the output. The child counts the calls of `pg.Pool.prototype.end` on stdout. The pool
 * points at a closed port, so it never connects.
 */
const CHILD = `
import pg from "pg";
const end = pg.Pool.prototype.end;
pg.Pool.prototype.end = function (...args) {
  console.log("pool end");
  return end.apply(this, args);
};
const { database } = await import("./lib/db.ts");
database();
const log = console.log;
console.log = (...args) => {
  log(...args);
  if (String(args[0]).startsWith("API listening")) process.emit("SIGTERM", "SIGTERM");
};
await import("./server/main.ts");
`;

/** A port that was free a moment ago. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test("on SIGTERM the API service closes the server, then ends the database pool once, and exits with 0", { timeout: 30000 }, async () => {
  const env = { ...process.env, PORT: String(await freePort()), NODE_ENV: "production" as const, DATABASE_URL: "postgres://owndex@127.0.0.1:1/owndex" };
  const child = spawn(process.execPath, ["--conditions=react-server", "--input-type=module", "-e", CHILD], { cwd: ROOT, env });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
  assert.equal(code, 0, output);
  assert.match(output, /SIGTERM: closing the API server/);
  assert.equal(output.match(/pool end/g)?.length, 1, output);
});
