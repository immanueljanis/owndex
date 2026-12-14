import { ATTRIBUTION } from "../../../lib/cg.ts";
import { json, toResponse } from "../../../lib/http.ts";
import { loadLanding } from "../../../lib/landing.ts";
import { enforceRateLimit } from "../../../lib/rate-limit.ts";

/**
 * The five landing cards and the CoinGecko attribution.
 * It keeps only its own limit (120 per minute per address) and spends no unit of the shared upstream limit:
 * the request names no brand, and the five brands are cached, so a caller cannot make it reach CoinGecko more often.
 */
export async function GET(req: Request): Promise<Response> {
  try {
    enforceRateLimit(req, "landing");
    return json({ cards: await loadLanding(), attribution: ATTRIBUTION });
  } catch (err) {
    return toResponse(err);
  }
}
