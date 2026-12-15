import { app } from "../../../../api/app.ts";

/**
 * Hands every `/api` call to the Hono app of `apps/api/app.ts`, so `npm run dev` and a single service answer the API
 * from the same route table as the API service.
 */
export function GET(req: Request): Response | Promise<Response> {
  return app.fetch(req);
}

export const POST = GET;
