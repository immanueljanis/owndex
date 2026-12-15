import { ATTRIBUTION } from "@owndex/core/cg.ts";
import { AppError, json, toResponse } from "@owndex/core/http.ts";
import { enforceRateLimit } from "@owndex/core/rate-limit.ts";
import { loadRwaList, searchRwa } from "@owndex/core/rwa.ts";

const MAX_QUERY_LENGTH = 60;
const MAX_RESULTS = 8;

export async function GET(req: Request): Promise<Response> {
  try {
    await enforceRateLimit(req, "search");
    const q = new URL(req.url).searchParams.get("q")?.trim() ?? "";
    if (q.length < 1 || q.length > MAX_QUERY_LENGTH) {
      throw new AppError("INVALID_INPUT", `q must be 1 to ${MAX_QUERY_LENGTH} characters`);
    }
    const results = searchRwa(await loadRwaList(), q, MAX_RESULTS);
    return json({ results, attribution: ATTRIBUTION });
  } catch (err) {
    return toResponse(err);
  }
}
