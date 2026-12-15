import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const MIN_VALUE_LENGTH = 8;
const ENV_FILES = [".env", ".env.local", ".env.production", ".env.production.local"];
const BUILD_DIRS = ["apps/web/.next/static", "apps/web/.next/server/app"];

/**
 * Keys whose values are public by design: they appear in code defaults, the README or the client bundle.
 * Every other key is checked, so a secret added to `.env` later is covered without an edit here.
 * `SOLANA_RPC_URL` and `AI_BASE_URL` are not listed on purpose, because provider and gateway URLs often embed an API key.
 */
export const PUBLIC_ENV_KEYS = [
  "APP_ORIGIN",
  "API_ORIGIN",
  "DETECT_MODEL",
  "CG_MINUTE_CAP",
  "CG_DAILY_CAP",
  "JUPITER_QUOTE_MINUTE_CAP",
  "AI_DAILY_CAP",
  "SPONSOR_GLOBAL_DAILY_CAP",
  "FEE_PAYER_MAX_LOSS_LAMPORTS",
  "BASE_URL",
  "NEWS_MODEL",
  "NEWS_DAILY_CAP",
  "ASK_MODEL",
  "ASK_DAILY_CAP",
];

/**
 * Values that are public although their key is checked: the default of a key, which is in the code and the README.
 * Only that exact value is skipped, so an `.env` with the default does not flag the README, and any other value is checked.
 * `scripts/check-secrets.test.ts` checks that it is the default base URL of `aiClient`.
 */
export const PUBLIC_DEFAULTS: Record<string, string> = { AI_BASE_URL: "https://api.deepseek.com/anthropic" };

function isCheckable(value: string | undefined): value is string {
  return value !== undefined && value.length >= MIN_VALUE_LENGTH;
}

/**
 * Picks the values of `env` that must never appear in a client bundle or a tracked file.
 * It drops every `NEXT_PUBLIC_*` key, every key in `PUBLIC_ENV_KEYS`, the exact default value of a key in
 * `PUBLIC_DEFAULTS`, and every value shorter than 8 characters.
 */
export function secretValues(env: Record<string, string | undefined>): string[] {
  return Object.entries(env)
    .filter(([key, value]) => !key.startsWith("NEXT_PUBLIC_") && !PUBLIC_ENV_KEYS.includes(key) && value !== PUBLIC_DEFAULTS[key])
    .map(([, value]) => value)
    .filter(isCheckable);
}

/**
 * Returns the paths of the files that contain at least one of `values`.
 * It returns paths only: no value is ever returned, printed or put in an error message.
 * Values shorter than 8 characters are ignored, because a short value matches by chance.
 * Each value is searched as UTF-8 and as UTF-16LE.
 * A path that is missing, is a symlink or is not a regular file is skipped.
 * Every regular file is read whole, binary or not, so a large binary cannot hide a value.
 */
export function findSecrets(values: string[], files: string[]): string[] {
  const needles = [...new Set(values)]
    .filter(isCheckable)
    .flatMap((value) => [Buffer.from(value), Buffer.from(value, "utf16le")]);
  if (needles.length === 0) return [];
  return files.filter((file) => {
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
    const content = readFileSync(file);
    return needles.some((needle) => content.includes(needle));
  });
}

/**
 * Collects the secret values of every env file that is present: `.env`, `.env.local`, `.env.production` and `.env.production.local`.
 */
function readEnvValues(): string[] {
  return ENV_FILES.filter((file) => existsSync(file)).flatMap((file) => secretValues(parseEnv(readFileSync(file, "utf8"))));
}

/**
 * Lists the client bundle (`apps/web/.next/static`) and the rendered pages and route code (`apps/web/.next/server/app`) when they exist.
 */
function listBuildFiles(): string[] {
  return BUILD_DIRS.filter((dir) => existsSync(dir)).flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" }).map((entry) => join(dir, entry)),
  );
}

/**
 * Lists every file that git tracks plus every file that git would add, so a new file with a pasted key is caught before `git add`.
 * Ignored files such as `.env` and `.next/` are not listed.
 */
function listGitFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split("\0").filter(Boolean);
}

/**
 * Checks that no secret value of 8 or more characters from the env files appears in the build output (`apps/web/.next/static`, `apps/web/.next/server/app`) or in a file that git lists.
 * Prints file paths only, never a value. Returns the process exit code: 0 for no match or nothing to check, 1 for a match.
 */
function main(): number {
  const values = readEnvValues();
  if (values.length === 0) {
    console.log("secrets: no .env values to check");
    return 0;
  }
  const files = [...new Set([...listBuildFiles(), ...listGitFiles()])];
  const hits = findSecrets(values, files);
  if (hits.length === 0) {
    console.log("secrets: 0 matches");
    return 0;
  }
  console.error(`secrets: ${hits.length} file(s) hold a .env value:`);
  for (const hit of hits) console.error(hit);
  return 1;
}

/**
 * True when Node started this file as the program, also when the path goes through a symlink or a junction.
 * It compares real paths: a plain path comparison is false for a link, and then the check would skip itself and exit 0.
 */
function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
}

if (isEntryPoint()) process.exitCode = main();
