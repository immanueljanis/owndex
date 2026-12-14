import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AppError, json, toResponse } from "../lib/http.ts";
import { POST as ask } from "./routes/ask.ts";
import { GET as best } from "./routes/best.ts";
import { GET as brand } from "./routes/brand.ts";
import { POST as detect } from "./routes/detect.ts";
import { GET as landing } from "./routes/landing.ts";
import { GET as logo } from "./routes/logo.ts";
import { GET as news } from "./routes/news.ts";
import { GET as search } from "./routes/search.ts";
import { POST as swapExecute } from "./routes/swap-execute.ts";
import { POST as swapOrder } from "./routes/swap-order.ts";
import { GET as wallet } from "./routes/wallet.ts";

/**
 * The answer to a body over a limit of the app: 400 `INVALID_INPUT` "Body is too large", the same answer that a route
 * gives for a body over its own limit, so a client sees one rule whichever limit cuts the body.
 */
function tooLarge(): Response {
  return toResponse(new AppError("INVALID_INPUT", "Body is too large"));
}

/** 2.2 MB for `/api/detect`, just above the 2,100,000 bytes that the route accepts, so the route keeps its own check. */
const detectBody = bodyLimit({ maxSize: 2_200_000, onError: tooLarge });

/** 64 KB for every other path under `/api`, above the 16 KB of the JSON routes and the 4 KB of ask. */
const apiBody = bodyLimit({ maxSize: 64 * 1024, onError: tooLarge });

/**
 * The one route table of the API. The API service serves it with `server/main.ts`, and Next serves it through
 * `app/api/[...path]/route.ts`, so both runtimes answer the same paths in the same way.
 * Each route gets the raw `Request`, and a route with a path parameter also gets `{ params }` in the shape that the
 * Next route files had, so the handlers in `server/routes` keep their signatures.
 * Every `/api` request body passes `detectBody` or `apiBody` before its route runs, so an oversized body never reaches a route.
 * `GET /health` is a liveness check: it answers 200 `{ ok: true }` with no limit, no database call and no upstream call.
 * An unknown path answers 404 `NOT_FOUND` and an error that a route does not catch answers 500 `INTERNAL`,
 * both in the error body of `lib/http.ts` with `Cache-Control: no-store`.
 */
export const app = new Hono();

app.use("/api/*", (c, next) => (c.req.path === "/api/detect" ? detectBody : apiBody)(c, next));
app.get("/health", () => json({ ok: true }));
app.get("/api/search", (c) => search(c.req.raw));
app.get("/api/landing", (c) => landing(c.req.raw));
app.get("/api/brand/:id", (c) => brand(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.get("/api/best/:id", (c) => best(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.get("/api/wallet/:address", (c) => wallet(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.get("/api/news/:id", (c) => news(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.get("/api/logo/:slug", (c) => logo(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.post("/api/detect", (c) => detect(c.req.raw));
app.post("/api/ask", (c) => ask(c.req.raw));
app.post("/api/swap/order", (c) => swapOrder(c.req.raw));
app.post("/api/swap/execute", (c) => swapExecute(c.req.raw));

app.notFound(() => toResponse(new AppError("NOT_FOUND", "No such route")));
app.onError((err) => toResponse(err));
