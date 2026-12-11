import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const MIN_VALUE_LENGTH = 8;
const STATIC_DIR = ".next/static";

/**
 * Keys whose values are public by design: they appear in code defaults, the README or the client bundle.
 * Every other key is checked, so a secret added to `.env` later is covered without an edit here.
 * `SOLANA_RPC_URL` is not listed on purpose, because provider URLs often embed an API key.
 */
export const PUBLIC_ENV_KEYS = [
  "APP_ORIGIN",
  "DETECT_MODEL",
  "CG_MINUTE_CAP",
  "AI_DAILY_CAP",
  "SPONSOR_GLOBAL_DAILY_CAP",
  "FEE_PAYER_MAX_LOSS_LAMPORTS",
];

function isCheckable(value: string | undefined): value is string {
  return value !== undefined && value.length >= MIN_VALUE_LENGTH;
}

/**
 * Picks the values of `env` that must never appear in a client bundle or a tracked file.
 * It drops every `NEXT_PUBLIC_*` key, every key in `PUBLIC_ENV_KEYS`, and every value shorter than 8 characters.
 */
export function secretValues(env: Record<string, string | undefined>): string[] {
  return Object.entries(env)
    .filter(([key]) => !key.startsWith("NEXT_PUBLIC_") && !PUBLIC_ENV_KEYS.includes(key))
    .map(([, value]) => value)
    .filter(isCheckable);
}

/**
 * Returns the paths of the files that contain at least one of `values`.
 * It returns paths only: no value is ever returned, printed or put in an error message.
 * Values shorter than 8 characters are ignored, because a short value matches by chance.
 * A path that is missing or is not a regular file is skipped.
 * Every regular file is read whole, binary or not, so a large binary cannot hide a value.
 */
export function findSecrets(values: string[], files: string[]): string[] {
  const needles = [...new Set(values)].filter(isCheckable).map((value) => Buffer.from(value));
  if (needles.length === 0) return [];
  return files.filter((file) => {
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return false;
    const content = readFileSync(file);
    return needles.some((needle) => content.includes(needle));
  });
}

function readEnvValues(): string[] {
  if (!existsSync(".env")) return [];
  return secretValues(parseEnv(readFileSync(".env", "utf8")));
}

function listStaticFiles(): string[] {
  if (!existsSync(STATIC_DIR)) return [];
  return readdirSync(STATIC_DIR, { recursive: true, encoding: "utf8" }).map((entry) => join(STATIC_DIR, entry));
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
 * Checks that no secret `.env` value of 8 or more characters appears in the client build (`.next/static`) or in a file that git tracks.
 * Prints file paths only, never a value. Returns the process exit code: 0 for no match or nothing to check, 1 for a match.
 */
function main(): number {
  const values = readEnvValues();
  if (values.length === 0) {
    console.log("secrets: no .env values to check");
    return 0;
  }
  const files = [...new Set([...listStaticFiles(), ...listGitFiles()])];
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
