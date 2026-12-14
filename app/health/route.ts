import { app } from "../../server/app.ts";

/** Answers `/health` from the Hono app, so the web service and a single service have the same liveness check as the API service. */
export function GET(req: Request): Response | Promise<Response> {
  return app.fetch(req);
}
