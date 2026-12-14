import Anthropic from "@anthropic-ai/sdk";
import { intEnv, requireEnv } from "./env.ts";
import { enforceDayBudgets } from "./rate-limit.ts";

/**
 * The model every Claude feature uses when its own model variable is not set.
 */
export const DEFAULT_MODEL = "claude-opus-5-5";

const DEFAULT_AI_DAILY_CAP = 2000;

/**
 * Builds the SDK client for one paid Claude feature, with the key from ANTHROPIC_API_KEY (CONFIG_MISSING when unset).
 * The client does not retry (`maxRetries: 0`), because the `ai` budget counts Claude calls: one budget unit pays for
 * exactly one billed attempt, and a retry is a new request that spends a new unit.
 * The log level is fixed at `warn`: at `debug` or `info` (for example from ANTHROPIC_LOG) the SDK logs the request body,
 * which can hold a user photo.
 */
export function claudeClient(timeoutMs: number): Anthropic {
  return new Anthropic({ apiKey: requireEnv("ANTHROPIC_API_KEY"), timeout: timeoutMs, maxRetries: 0, logLevel: "warn" });
}

/**
 * The request fields for server-side fallbacks. For a `claude-opus-*` model, `fallbacks: "default"` retries a declined
 * request on the model Anthropic picks for the refusal category. Other models get no `betas` and no `fallbacks` field:
 * Claude Haiku 5.5 has no server-side fallback, and its docs say not to send the parameter.
 */
export function fallbackParams(model: string) {
  return model.startsWith("claude-opus-") ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {};
}

/**
 * Cleans text that a model, a web page or a user wrote before it goes into a response or a prompt. It removes format
 * characters (bidi overrides, zero-width characters) and the whole Unicode tag block U+E0000 to U+E007F, which a model
 * can read although a person sees nothing. It turns each run of whitespace, control characters and line and paragraph
 * separators into one space, so "a\nb" stays two words and "a \n b" is "a b". It trims, and cuts the text to `max`
 * code points, so a cut never splits an emoji into a lone surrogate. Format characters go first, so a format character
 * between two line breaks does not split their run.
 */
export function cleanText(text: string, max: number): string {
  return Array.from(text.replace(/[\p{Cf}\u{E0000}-\u{E007F}]/gu, "").replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim()).slice(0, max).join("");
}

/**
 * The HTTP status of a failed SDK call for a log line, or "none" for a timeout or a connection error.
 * Only the status is logged, never the upstream body.
 */
export function errorStatus(err: unknown): number | "none" {
  return err instanceof Anthropic.APIError ? (err.status ?? "none") : "none";
}

/**
 * Spends the budget units of one paid Claude call in one step, all or nothing: one unit of the route budget `name`
 * (the cap comes from the environment variable `capEnvKey`, else `defaultCap`, per UTC day) and one unit of the shared
 * `ai` budget (`AI_DAILY_CAP`, default 2000). A used-up route budget spends no `ai` unit, so one route cannot starve
 * the others, and a used-up `ai` budget spends no route unit. Both live in the day counts (`enforceDayBudgets`).
 * Either budget used up, or day counts that fail, throws BUSY. Brand detection has no route budget of its own and calls
 * it with no arguments, which spends the `ai` unit only. Call it after the key check and the input checks,
 * and before the SDK call, so a request that fails early spends nothing.
 */
export function spendAiBudget(): Promise<void>;
export function spendAiBudget(name: string, capEnvKey: string, defaultCap: number): Promise<void>;
export async function spendAiBudget(name?: string, capEnvKey?: string, defaultCap?: number): Promise<void> {
  const ai: [string, number] = ["ai", intEnv("AI_DAILY_CAP", DEFAULT_AI_DAILY_CAP)];
  const route: [string, number][] = name !== undefined && capEnvKey !== undefined && defaultCap !== undefined ? [[name, intEnv(capEnvKey, defaultCap)]] : [];
  await enforceDayBudgets([...route, ai]);
}
