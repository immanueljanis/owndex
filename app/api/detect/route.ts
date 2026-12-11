import { getBrand } from "../../../lib/brand.ts";
import { DETECT_BODY_BYTES, detectBrand, handleDetect } from "../../../lib/detect.ts";
import { json, readJson, toResponse } from "../../../lib/http.ts";
import { enforceRateLimit } from "../../../lib/rate-limit.ts";
import { loadRwaList } from "../../../lib/rwa.ts";

/**
 * Body: `{ image: { base64, mediaType } }`, at most 2100000 bytes. Each address may call it 60 times per minute,
 * because each call costs one Claude request.
 * Imports use relative paths, not `@/lib`, because lib/detect.test.ts loads this route under `node --test`, which cannot resolve the alias.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    enforceRateLimit(req, "detect", 60);
    const body = await readJson(req, DETECT_BODY_BYTES);
    return json(await handleDetect(body, { detect: detectBrand, loadRwaList, getBrand }));
  } catch (err) {
    return toResponse(err);
  }
}
