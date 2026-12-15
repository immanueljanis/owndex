import { NextResponse, type NextRequest } from "next/server.js";
import { optionalEnv } from "@owndex/core/env.ts";

/**
 * Sends every `/api` call to the API service when `API_ORIGIN` is set, so the web service holds no secret.
 * The browser keeps one origin. The proxy passes the request headers on unchanged, so the API still sees the client address
 * that the reverse proxy added to `x-forwarded-for`, and the `Origin` and `sec-fetch-site` headers of the browser.
 * Without `API_ORIGIN` the app answers its own `/api` routes.
 */
export function proxy(req: NextRequest): NextResponse {
  const api = optionalEnv("API_ORIGIN");
  if (!api) return NextResponse.next();
  return NextResponse.rewrite(new URL(req.nextUrl.pathname + req.nextUrl.search, api));
}

export const config = { matcher: "/api/:path*" };
