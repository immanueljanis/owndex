import { ATTRIBUTION } from "@owndex/core/cg.ts";
import { json, toResponse } from "@owndex/core/http.ts";
import { loadLanding } from "@owndex/core/landing.ts";
import { enforceRateLimit } from "@owndex/core/rate-limit.ts";

/**
 * The landing cards and the CoinGecko attribution.
 * It keeps only its own limit (120 per minute per address) and spends no unit of the shared upstream limit:
 * the request names no brand, and the landing brands are cached, so a caller cannot make it reach CoinGecko more often.
 */
export async function GET(req: Request): Promise<Response> {
  try {
    await enforceRateLimit(req, "landing");
    return json({ cards: await loadLanding(), attribution: ATTRIBUTION });
  } catch (err) {
    return toResponse(err);
  }
}
