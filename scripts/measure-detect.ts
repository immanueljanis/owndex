import { readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { DEFAULT_MODEL } from "@owndex/core/ai.ts";
import { getBrand } from "@owndex/core/brand.ts";
import { detectBrand, handleDetect, type DetectImage } from "@owndex/core/detect.ts";
import { optionalEnv } from "@owndex/core/env.ts";
import { AppError } from "@owndex/core/http.ts";
import { loadRwaList } from "@owndex/core/rwa.ts";

const MEDIA_TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

/**
 * Measures brand detection on real photos with the model of DETECT_MODEL, else deepseek-flash, the same model that the
 * server uses. The model must read images: the DeepSeek docs name deepseek-flash as the only DeepSeek model that does.
 * Run: `node --conditions=react-server --env-file-if-exists=.env scripts/measure-detect.ts <photo dir>`.
 * Each .jpg, .jpeg, .png and .webp file goes through `handleDetect` once, so validation, matching and the price
 * lookup are the server's own. It prints one line per photo: file, model, detect time in ms, the ticker, match id and
 * confidence of the first brand, and the number of brands.
 * Downscale the photos first: the base64 of each file must fit the server limit of 2000000 characters (about 1.5 MB), else the line is `error INVALID_INPUT`.
 * Without AI_API_KEY it prints `blocked: AI_API_KEY missing` and exits with code 2 before any request.
 * Each line costs one paid model request, so the script is run by hand and is never part of `npm test`.
 */
async function main(dir: string | undefined): Promise<number> {
  if (!optionalEnv("AI_API_KEY")) {
    console.log("blocked: AI_API_KEY missing");
    return 2;
  }
  if (!dir) {
    console.log("usage: node --conditions=react-server --env-file-if-exists=.env scripts/measure-detect.ts <photo dir>");
    return 1;
  }
  const model = optionalEnv("DETECT_MODEL") ?? DEFAULT_MODEL;
  for (const file of (await readdir(dir)).sort()) {
    const mediaType = MEDIA_TYPES[extname(file).toLowerCase()];
    if (!mediaType) continue;
    const image = { base64: (await readFile(join(dir, file))).toString("base64"), mediaType };
    let ms = 0;
    const detect = async (input: DetectImage) => {
      const start = performance.now();
      try {
        return await detectBrand(input, { model });
      } finally {
        ms = Math.round(performance.now() - start);
      }
    };
    try {
      const res = await handleDetect({ image }, { detect, loadRwaList, getBrand });
      console.log(`${file} ${model} ${ms} ms ticker=${res.ticker} match=${res.match?.id ?? null} confidence=${res.confidence} brands=${res.brands.length}`);
    } catch (err) {
      console.log(`${file} ${model} error ${err instanceof AppError ? err.code : "INTERNAL"}`);
    }
  }
  return 0;
}

process.exitCode = await main(process.argv[2]);
