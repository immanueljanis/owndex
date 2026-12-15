/** A liveness check of the web service: 200 `{ ok: true }` with `Cache-Control: no-store`. It calls nothing else, not even the API service. */
export function GET(): Response {
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
