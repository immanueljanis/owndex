import { closeDb, failureCode, prepareDatabase } from "@owndex/core/db.ts";
import { intEnv } from "@owndex/core/env.ts";
import { releaseHolds } from "@owndex/core/swap.ts";
import { stopHealth } from "./app.ts";
import { createApiServer } from "./http.ts";

const PORT = intEnv("PORT", 3000);
const SHUTDOWN_GRACE_MS = 8_000;
const SHUTDOWN_LIMIT_MS = 9_500;
const IDLE_SWEEP_MS = 500;
let closing = false;
let ending = false;

const server = createApiServer();

/**
 * The last step of a shutdown, once: it releases the execute claims and the settle hold of this process
 * (`releaseHolds`), so another replica can take those orders at once, and exits with `code`, which closes every
 * connection that is left. A stop in time (code 0) first ends the database pool with `closeDb`, so PostgreSQL sees each
 * connection close at once. A pool that fails to end logs one line with the error code; the exit then ends its
 * connections.
 */
async function end(code: number): Promise<void> {
  if (ending) return;
  ending = true;
  await releaseHolds();
  if (code === 0) await closeDb().catch((err) => console.error(`Closing the database pool failed (${failureCode(err)})`));
  process.exit(code);
}

/**
 * Stops the service on SIGTERM or SIGINT. `/health` answers 503 from then on (`stopHealth`). The server stops taking
 * connections, each running request may finish for up to 8 seconds, and each connection closes as soon as it is idle.
 * Then `end` runs with code 0. After 8 seconds `end` runs with code 1 while requests still run. After 9.5 seconds the
 * process exits with 1 whatever still runs, before Docker's default stop timeout of 10 seconds kills the container. A
 * second signal ends the process at once.
 */
function shutdown(signal: NodeJS.Signals): void {
  if (closing) process.exit(1);
  closing = true;
  stopHealth();
  console.log(`${signal}: closing the API server`);
  server.close(() => void end(0));
  setInterval(() => server.closeIdleConnections(), IDLE_SWEEP_MS).unref();
  setTimeout(() => {
    if (!ending) console.error(`Requests still running after ${SHUTDOWN_GRACE_MS} ms, closing them`);
    void end(1);
  }, SHUTDOWN_GRACE_MS).unref();
  setTimeout(() => {
    console.error(`The shutdown still runs after ${SHUTDOWN_LIMIT_MS} ms, ending it`);
    process.exit(1);
  }, SHUTDOWN_LIMIT_MS).unref();
}

/**
 * Logs a promise rejection or an exception that no code caught, with the error name only, and keeps the process running,
 * as `next start` did for the API routes before. Without it Node ends the process, and every running request with it.
 */
function logUncaught(kind: string, err: unknown): void {
  console.error(`${kind}: ${err instanceof Error ? err.name : typeof err}`);
}

/**
 * Applies the schema steps (`prepareDatabase`), then listens on `PORT`. A failed step, or a missing `DATABASE_URL` in
 * production, logs one line with the error code and exits with 1 before the server listens, so a replica with a broken
 * schema never answers a health check. A stop signal during the steps ends the process without a listen.
 */
async function start(): Promise<void> {
  try {
    await prepareDatabase();
  } catch (err) {
    console.error(`Schema steps failed (${failureCode(err)})`);
    process.exit(1);
  }
  if (closing) return;
  server.listen(PORT, "0.0.0.0", () => console.log(`API listening on port ${PORT}`));
}

process.on("unhandledRejection", (err) => logUncaught("Unhandled rejection", err));
process.on("uncaughtException", (err) => logUncaught("Uncaught exception", err));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
void start();
