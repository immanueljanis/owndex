import { getBrand } from "../../../lib/brand.ts";
import { DETECT_BODY_BYTES, detectBrand, handleDetect } from "../../../lib/detect.ts";
import { json, readJson, toResponse } from "../../../lib/http.ts";
import { DAY_MS } from "../../../lib/parse.ts";
import { enforceRateLimit } from "../../../lib/rate-limit.ts";
import { loadRwaList } from "../../../lib/rwa.ts";

/**
 * Body: `{ image: { base64, mediaType } }`, at most 2100000 bytes. Each address may call it 60 times per minute
 * and 200 times per day, because each call costs one Claude request. Without the day limit, one address could use
 * the whole default `ai` budget of 2000 calls per day in about 34 minutes.
 * Imports use relative paths, not `@/lib`, because lib/detect.test.ts loads this route under `node --test`,
 * which cannot resolve the alias.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    enforceRateLimit(req, "detect", 60);
    enforceRateLimit(req, "detect-day", 200, DAY_MS);
    const body = await readJson(req, DETECT_BODY_BYTES);
    return json(await handleDetect(body, { detect: detectBrand, loadRwaList, getBrand }));
  } catch (err) {
    return toResponse(err);
  }
}
