import { createServer } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { intEnv } from "../lib/env.ts";
import { app } from "./app.ts";

const PORT = intEnv("PORT", 3000);
const SHUTDOWN_GRACE_MS = 25_000;
const IDLE_SWEEP_MS = 500;
let closing = false;

/**
 * The API service: the Hono app of `server/app.ts` on `PORT` (default 3000) on every interface.
 * Node stops no request while its route runs, because the server has no socket idle timeout (`timeout` stays 0),
 * so company news, which can wait for two upstream calls of up to 90 seconds each, finishes.
 * `requestTimeout` (200 s) bounds only the time to receive a request, so a slow upload cannot hold a socket for ever.
 * `keepAliveTimeout` (65 s) is longer than the idle timeout of the proxy in front, so the proxy closes an idle
 * connection first and never sends a request on a socket that Node is closing. `headersTimeout` (66 s) is above it.
 */
const server = createServer(
  { requestTimeout: 200_000, headersTimeout: 66_000, keepAliveTimeout: 65_000 },
  getRequestListener(app.fetch),
);

/**
 * Stops the service on SIGTERM or SIGINT. The server stops taking connections, each running request may finish
 * for up to 25 seconds, and each connection closes as soon as it is idle. The process then exits with 0.
 * After 25 seconds it closes every connection that is left and exits with 1. A second signal ends the process at once.
 */
function shutdown(signal: NodeJS.Signals): void {
  if (closing) process.exit(1);
  closing = true;
  console.log(`${signal}: closing the API server`);
  server.close(() => process.exit(0));
  setInterval(() => server.closeIdleConnections(), IDLE_SWEEP_MS).unref();
  setTimeout(() => {
    console.error(`Requests still running after ${SHUTDOWN_GRACE_MS} ms, closing them`);
    server.closeAllConnections();
    process.exit(1);
  }, SHUTDOWN_GRACE_MS).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
server.listen(PORT, "0.0.0.0", () => console.log(`API listening on port ${PORT}`));
