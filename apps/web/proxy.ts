import { NextResponse, type NextRequest } from "next/server.js";
import { optionalEnv } from "@owndex/core/env.ts";
import { AppError, toResponse } from "@owndex/core/http.ts";

/**
 * Sends every `/api` call to the API service when `API_ORIGIN` is set, so the web service holds no secret.
 * The browser keeps one origin. The proxy passes the request headers on unchanged, so the API still sees the client address
 * that the reverse proxy added to `x-forwarded-for`, and the `Origin` and `sec-fetch-site` headers of the browser.
 * The web app has no `/api` route of its own. Without `API_ORIGIN` each `/api` call answers 500 `CONFIG_MISSING` in the error
 * body of the API, so a deploy that misses the variable says so at once.
 */
export function proxy(req: NextRequest): NextResponse | Response {
  const api = optionalEnv("API_ORIGIN");
  if (!api) return toResponse(new AppError("CONFIG_MISSING", "Missing environment variable API_ORIGIN"));
  return NextResponse.rewrite(new URL(req.nextUrl.pathname + req.nextUrl.search, api));
}

export const config = { matcher: "/api/:path*" };
