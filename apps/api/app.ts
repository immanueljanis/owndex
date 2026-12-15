import { Hono } from "hono";
import { AppError, json, toResponse } from "@owndex/core/http.ts";
import { enforceSameSite } from "@owndex/core/rate-limit.ts";
import { POST as ask } from "./routes/ask.ts";
import { GET as best } from "./routes/best.ts";
import { GET as brand } from "./routes/brand.ts";
import { POST as detect } from "./routes/detect.ts";
import { GET as landing } from "./routes/landing.ts";
import { GET as logo } from "./routes/logo.ts";
import { GET as market } from "./routes/market.ts";
import { GET as news } from "./routes/news.ts";
import { GET as newsImage } from "./routes/news-image.ts";
import { GET as profile } from "./routes/profile.ts";
import { GET as search } from "./routes/search.ts";
import { POST as swapExecute } from "./routes/swap-execute.ts";
import { POST as swapOrder } from "./routes/swap-order.ts";
import { GET as wallet } from "./routes/wallet.ts";

/** 2.2 MB for `/api/detect`, just above the 2,100,000 bytes that the route accepts, so the route keeps its own check. */
const DETECT_LIMIT_BYTES = 2_200_000;

/** 64 KB for every other path under `/api`, above the 16 KB of the JSON routes and the 4 KB of ask. */
const API_LIMIT_BYTES = 64 * 1024;

/**
 * The checks that run before any `/api` route, without reading the body.
 * A cross-site browser request gets 403 `FORBIDDEN` first, as each route would answer.
 * A declared `Content-Length` over the limit of the path gives 400 `INVALID_INPUT` "Body is too large", the answer of the
 * route limit, before the route spends a unit of its per-IP limit. Node refuses a body longer than it declares.
 * A body with no declared size goes to the route, which runs its per-IP limit first and then reads the body chunk by chunk
 * under its own cap (`readText` in `packages/core/http.ts`), so the app keeps no body in memory.
 */
function checkRequest(req: Request, path: string): void {
  enforceSameSite(req);
  const length = Number(req.headers.get("content-length"));
  if (length > (path === "/api/detect" ? DETECT_LIMIT_BYTES : API_LIMIT_BYTES)) throw new AppError("INVALID_INPUT", "Body is too large");
}

/**
 * The one route table of the API. The API service serves it with `apps/api/main.ts`. The web app has no route of its own
 * under `/api`: its proxy sends each `/api` call here.
 * Each route gets the raw `Request`, and a route with a path parameter also gets `{ params }` in the shape that the
 * Next route files had, so the handlers in `apps/api/routes` keep their signatures.
 * Every `/api` request passes `checkRequest` before its route runs. A path with or without a trailing slash is the same route.
 * `GET /health` is a liveness check: it answers 200 `{ ok: true }` with no limit, no database call and no upstream call,
 * and 503 `{ ok: false }` once `stopHealth` ran.
 * An unknown path answers 404 `NOT_FOUND` and an error that a route does not catch answers 500 `INTERNAL`,
 * both in the error body of `packages/core/http.ts` with `Cache-Control: no-store`.
 */
export const app = new Hono({ strict: false });

let stopping = false;

/**
 * Makes `GET /health` answer 503 `{ ok: false }` from now on. The API service calls it at SIGTERM, so a health check
 * sees the replica leave while its running requests finish.
 */
export function stopHealth(): void {
  stopping = true;
}

app.use("/api/*", (c, next) => {
  checkRequest(c.req.raw, c.req.path);
  return next();
});
app.get("/health", () => (stopping ? json({ ok: false }, { status: 503 }) : json({ ok: true })));
app.get("/api/search", (c) => search(c.req.raw));
app.get("/api/landing", (c) => landing(c.req.raw));
app.get("/api/brand/:id", (c) => brand(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.get("/api/market/:id", (c) => market(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.get("/api/best/:id", (c) => best(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.get("/api/wallet/:address", (c) => wallet(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.get("/api/news/:id", (c) => news(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.get("/api/news-image", (c) => newsImage(c.req.raw));
app.get("/api/profile/:id", (c) => profile(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.get("/api/logo/:slug", (c) => logo(c.req.raw, { params: Promise.resolve(c.req.param()) }));
app.post("/api/detect", (c) => detect(c.req.raw));
app.post("/api/ask", (c) => ask(c.req.raw));
app.post("/api/swap/order", (c) => swapOrder(c.req.raw));
app.post("/api/swap/execute", (c) => swapExecute(c.req.raw));

app.notFound(() => toResponse(new AppError("NOT_FOUND", "No such route")));
app.onError((err) => toResponse(err));
