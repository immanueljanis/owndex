import { createServer, type Server } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { app } from "./app.ts";

/**
 * The HTTP server of the API service, not yet listening: the Hono app of `apps/api/app.ts` through `@hono/node-server`.
 * Node stops no request while its route runs, because the server has no socket idle timeout (`timeout` stays 0),
 * so company news, which can wait for its CoinGecko reads and one model call of up to 90 seconds, finishes.
 * `requestTimeout` (200 s) bounds only the time to receive a request, so a slow upload cannot hold a socket for ever.
 * `keepAliveTimeout` is 0: the server never closes an idle keep-alive connection. The only client is the web proxy, whose
 * connection pool keeps idle sockets with no time limit, so a server-side idle close could race a request that the proxy
 * sends on that socket. The pool caps its idle sockets, and the shutdown closes idle connections itself.
 * `overrideGlobalObjects` is false, so the routes build their answers with the Request and Response classes of Node,
 * the same classes that the tests use.
 */
export function createApiServer(): Server {
  return createServer({ requestTimeout: 200_000, keepAliveTimeout: 0 }, getRequestListener(app.fetch, { overrideGlobalObjects: false }));
}
