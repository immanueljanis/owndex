import { Hono } from "hono";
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
 * The one route table of the API. The API service serves it with `server/main.ts`, and Next serves it through
 * `app/api/[...path]/route.ts`, so both runtimes answer the same paths in the same way.
 * Each route gets the raw `Request`, and a route with a path parameter also gets `{ params }` in the shape that the
 * Next route files had, so the handlers in `server/routes` keep their signatures.
 * `GET /health` is a liveness check: it answers 200 `{ ok: true }` with no limit, no database call and no upstream call.
 * An unknown path answers 404 `NOT_FOUND` and an error that a route does not catch answers 500 `INTERNAL`,
 * both in the error body of `lib/http.ts` with `Cache-Control: no-store`.
 */
export const app = new Hono();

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
