import { closeDb, failureCode, prepareDatabase } from "../lib/db.ts";
import { intEnv } from "../lib/env.ts";
import { stopHealth } from "./app.ts";
import { createApiServer } from "./http.ts";

const PORT = intEnv("PORT", 3000);
const SHUTDOWN_GRACE_MS = 8_000;
const IDLE_SWEEP_MS = 500;
let closing = false;

const server = createApiServer();

/**
 * Stops the service on SIGTERM or SIGINT. `/health` answers 503 from then on (`stopHealth`). The server stops taking
 * connections, each running request may finish
 * for up to 8 seconds, and each connection closes as soon as it is idle. Then `closeDb` ends the database pool, so
 * PostgreSQL sees each connection close at once, and the process exits with 0. A pool that fails to end logs one line
 * with the error code; the exit then ends its connections.
 * After 8 seconds it closes every connection that is left and exits with 1, before Docker's default stop timeout of
 * 10 seconds kills the container. A second signal ends the process at once.
 */
function shutdown(signal: NodeJS.Signals): void {
  if (closing) process.exit(1);
  closing = true;
  stopHealth();
  console.log(`${signal}: closing the API server`);
  server.close(() => {
    closeDb()
      .catch((err) => console.error(`Closing the database pool failed (${failureCode(err)})`))
      .finally(() => process.exit(0));
  });
  setInterval(() => server.closeIdleConnections(), IDLE_SWEEP_MS).unref();
  setTimeout(() => {
    console.error(`Requests still running after ${SHUTDOWN_GRACE_MS} ms, closing them`);
    server.closeAllConnections();
    process.exit(1);
  }, SHUTDOWN_GRACE_MS).unref();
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
