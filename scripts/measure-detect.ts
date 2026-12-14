import { readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { getBrand } from "../lib/brand.ts";
import { detectBrand, handleDetect, type DetectImage } from "../lib/detect.ts";
import { optionalEnv } from "../lib/env.ts";
import { AppError } from "../lib/http.ts";
import { loadRwaList } from "../lib/rwa.ts";

const MODELS = ["deepseek-flash"];
const MEDIA_TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

/**
 * Measures brand detection on real photos with each model of MODELS. Only deepseek-flash is listed, because the DeepSeek docs
 * name it as the only DeepSeek model that reads images.
 * Run: `node --conditions=react-server --env-file-if-exists=.env scripts/measure-detect.ts <photo dir>`.
 * Each .jpg, .jpeg, .png and .webp file goes through `handleDetect` once per model, so validation, matching and the price
 * lookup are the server's own. It prints one line per photo and model: file, model, detect time in ms, ticker, match id, confidence.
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
  for (const file of (await readdir(dir)).sort()) {
    const mediaType = MEDIA_TYPES[extname(file).toLowerCase()];
    if (!mediaType) continue;
    const image = { base64: (await readFile(join(dir, file))).toString("base64"), mediaType };
    for (const model of MODELS) {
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
        console.log(`${file} ${model} ${ms} ms ticker=${res.ticker} match=${res.match?.id ?? null} confidence=${res.confidence}`);
      } catch (err) {
        console.log(`${file} ${model} error ${err instanceof AppError ? err.code : "INTERNAL"}`);
      }
    }
  }
  return 0;
}

process.exitCode = await main(process.argv[2]);
