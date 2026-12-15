import { getBrand } from "@owndex/core/brand.ts";
import { DETECT_BODY_BYTES, detectBrand, handleDetect } from "@owndex/core/detect.ts";
import { json, readJson, toResponse } from "@owndex/core/http.ts";
import { DAY_MS } from "@owndex/core/parse.ts";
import { enforceRateLimit } from "@owndex/core/rate-limit.ts";
import { loadRwaList } from "@owndex/core/rwa.ts";

/**
 * Body: `{ image: { base64, mediaType } }`, at most 2100000 bytes. Each address may call it 60 times per minute
 * and 200 times per day, because each call costs one model request. Without the day limit, one address could use
 * the whole default `ai` budget of 2000 calls per day in about 34 minutes.
 * Imports use relative paths, not `@/lib`, because packages/core/detect.test.ts loads this route under `node --test`,
 * which cannot resolve the alias.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    await enforceRateLimit(req, "detect", 60);
    await enforceRateLimit(req, "detect-day", 200, DAY_MS);
    const body = await readJson(req, DETECT_BODY_BYTES);
    return json(await handleDetect(body, { detect: detectBrand, loadRwaList, getBrand }));
  } catch (err) {
    return toResponse(err);
  }
}
