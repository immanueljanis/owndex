import { ATTRIBUTION } from "../../../lib/cg.ts";
import { AppError, json, toResponse } from "../../../lib/http.ts";
import { enforceRateLimit } from "../../../lib/rate-limit.ts";
import { loadRwaList, searchRwa } from "../../../lib/rwa.ts";

const MAX_QUERY_LENGTH = 60;
const MAX_RESULTS = 8;

export async function GET(req: Request): Promise<Response> {
  try {
    enforceRateLimit(req, "search");
    enforceRateLimit(req, "upstream", 30);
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
