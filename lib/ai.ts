import Anthropic from "@anthropic-ai/sdk";
import { intEnv, optionalEnv, requireEnv } from "./env.ts";
import { AppError } from "./http.ts";
import { isRecord } from "./parse.ts";
import { enforceDayBudgets } from "./rate-limit.ts";

/**
 * The model every AI feature uses when its own model variable is not set. DeepSeek docs: `deepseek-flash`
 * (DeepSeek-V4.1-Flash, 1M context) is the only DeepSeek model that reads images; `deepseek-v4-pro` replaces an image
 * with the text `[Unsupported Image]`, so brand detection needs `deepseek-flash`.
 */
export const DEFAULT_MODEL = "deepseek-flash";

/**
 * The Anthropic-format endpoint of DeepSeek. The SDK sends `/v1/messages` under it. DeepSeek docs: the `x-api-key`
 * header works, and the `anthropic-version` and `anthropic-beta` headers are ignored.
 */
const DEFAULT_BASE_URL = "https://api.deepseek.com/anthropic";

const DEFAULT_AI_DAILY_CAP = 2000;
const LOCAL_HOSTS = ["localhost", "127.0.0.1"];

/** The part of the SDK client that the model calls use: the non-beta Messages API only. */
export type AiClient = Pick<Anthropic, "messages">;

/**
 * The request fields that a model call may send. The SDK parameter types also accept Anthropic-only fields such as
 * `container`, `service_tier` or `speed`, so `createMessage` takes this narrower type and the compiler refuses them.
 */
export type MessageParams = Pick<
  Anthropic.MessageCreateParamsNonStreaming,
  "model" | "max_tokens" | "messages" | "system" | "tools" | "tool_choice" | "thinking" | "output_config"
>;

/**
 * The base URL of the model API: AI_BASE_URL, else the DeepSeek endpoint. It must use https, so the key never goes in
 * cleartext. Plain http is allowed only for the hosts `localhost` and `127.0.0.1`, which a local test server uses.
 * Any other URL, or one that does not parse, throws CONFIG_MISSING.
 */
function baseUrl(): string {
  const url = optionalEnv("AI_BASE_URL") ?? DEFAULT_BASE_URL;
  const parsed = URL.parse(url);
  if (parsed?.protocol === "https:" || (parsed?.protocol === "http:" && LOCAL_HOSTS.includes(parsed.hostname))) return url;
  throw new AppError("CONFIG_MISSING", "AI_BASE_URL must use https");
}

/**
 * Checks the model configuration and returns it: the key from AI_API_KEY and the base URL from `baseUrl`. A missing
 * key or a refused base URL throws CONFIG_MISSING. Detect, news and ask call it before they spend a budget unit, so a
 * wrong configuration spends nothing.
 */
export function requireAiConfig(): { apiKey: string; baseURL: string } {
  return { apiKey: requireEnv("AI_API_KEY"), baseURL: baseUrl() };
}

/**
 * Builds the SDK client for one paid model call from `requireAiConfig`. The explicit base URL means ANTHROPIC_BASE_URL has no effect, and
 * the explicit key means the SDK reads no other credential from the environment.
 * The key goes in the `x-api-key` header, the one that DeepSeek documents. This SDK version sends `apiKey` as
 * `Authorization: Bearer`, so the default headers set `x-api-key` and remove `Authorization` (a null header is removed).
 * A redirect fails the request (`redirect: "error"`). fetch removes only `Authorization`, `Cookie` and
 * `Proxy-Authorization` on a redirect to another origin, so a followed redirect would send `x-api-key` there.
 * The client does not retry (`maxRetries: 0`), because the `ai` budget counts model calls: one budget unit pays for
 * exactly one billed attempt, and a retry is a new request that spends a new unit.
 * The log level is fixed at `warn`: at `debug` or `info` (for example from ANTHROPIC_LOG) the SDK logs the request body,
 * which can hold a user photo. The timeout is set per request by `createMessage`.
 */
export function aiClient(): Anthropic {
  const { apiKey, baseURL } = requireAiConfig();
  return new Anthropic({
    apiKey,
    baseURL,
    defaultHeaders: { "x-api-key": apiKey, authorization: null },
    fetchOptions: { redirect: "error" },
    maxRetries: 0,
    logLevel: "warn",
  });
}

/**
 * Sends one model request through the non-beta Messages API, with the timeout of the calling feature. Every model call
 * of detect, news and ask goes through this function, so the answer is checked once, here.
 * The SDK `timeout` stops when the response headers arrive, and DeepSeek can send the headers and blank keep-alive
 * lines long before the generation ends. The `signal` keeps the same deadline armed through the body read, so a call
 * stops after `timeoutMs` in total, and the caller maps the abort to its UPSTREAM_ERROR like any other failed call.
 * The SDK does not check the body of a 200 answer. DeepSeek can answer 200 with an error body
 * (`{"type":"error","error":{...}}`) when a generation fails. An answer is used only when its `type` is `message` and its
 * `content` is a list of objects. Any other body throws an SDK `APIError` with status 200, so each caller maps it to
 * its own UPSTREAM_ERROR, like any other failed call, and logs status 200.
 */
export async function createMessage(client: AiClient, params: MessageParams, timeoutMs: number): Promise<Anthropic.Message> {
  const message = await client.messages.create(params, { timeout: timeoutMs, signal: AbortSignal.timeout(timeoutMs) });
  const body: unknown = message;
  if (isRecord(body) && body.type === "message" && Array.isArray(body.content) && body.content.every(isRecord)) return message;
  throw new Anthropic.APIError(200, undefined, "The model API answered 200 without a message", undefined);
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
 * Spends the budget units of one paid model call in one step, all or nothing: one unit of the route budget `name`
 * (the cap comes from the environment variable `capEnvKey`, else `defaultCap`, per UTC day) and one unit of the shared
 * `ai` budget (`AI_DAILY_CAP`, default 2000). A used-up route budget spends no `ai` unit, so one route cannot starve
 * the others, and a used-up `ai` budget spends no route unit. Both live in the day counts (`enforceDayBudgets`).
 * Either budget used up, or day counts that fail, throws BUSY. Brand detection has no route budget of its own and calls
 * it with no arguments, which spends the `ai` unit only. Call it after `requireAiConfig` and the input checks,
 * and before the SDK call, so a request that fails early spends nothing.
 */
export function spendAiBudget(): Promise<void>;
export function spendAiBudget(name: string, capEnvKey: string, defaultCap: number): Promise<void>;
export async function spendAiBudget(name?: string, capEnvKey?: string, defaultCap?: number): Promise<void> {
  const ai: [string, number] = ["ai", intEnv("AI_DAILY_CAP", DEFAULT_AI_DAILY_CAP)];
  const route: [string, number][] = name !== undefined && capEnvKey !== undefined && defaultCap !== undefined ? [[name, intEnv(capEnvKey, defaultCap)]] : [];
  await enforceDayBudgets([...route, ai]);
}
