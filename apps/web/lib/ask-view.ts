import type { ask } from "@owndex/core/ask.ts";
import { REFUSAL_ANSWER } from "@owndex/core/ask-refusal.ts";
import type { ApiResult } from "./api.ts";

export type AskAnswer = Awaited<ReturnType<typeof ask>>;

/** The most characters of one question, the limit that `/api/ask` documents. */
export const MAX_QUESTION = 500;

/**
 * Cleans the text of the question box: each run of whitespace becomes one space, and the ends are trimmed.
 * `length` counts characters (code points), as the API does. `question` is the text to send, or null when it is empty or
 * longer than {@link MAX_QUESTION}.
 */
export function checkQuestion(text: string): { question: string | null; length: number } {
  const cleaned = text.replace(/\s+/g, " ").trim();
  const length = Array.from(cleaned).length;
  return { question: length >= 1 && length <= MAX_QUESTION ? cleaned : null, length };
}

/**
 * What the question box shows after the call. `refused` is the fixed sentence of the API for a question it does not
 * answer. `credit` is true when the answer carries the CoinGecko attribution.
 */
export type AskView = { kind: "answer"; text: string; credit: boolean } | { kind: "refused"; text: string } | { kind: "problem"; message: string };

/** The plain message of the error codes that the ask route documents. */
export const ASK_PROBLEMS = {
  BUSY: "Owndex cannot take more questions right now. Try again later, or tomorrow if the limit for today is used up.",
  UPSTREAM_ERROR: "We could not get an answer just now. Try again in a moment.",
  INVALID_INPUT: `We could not read that question. Ask it in plain words, in 1 to ${MAX_QUESTION} characters.`,
  CONFIG_MISSING: "Questions are not set up here yet.",
} as const;

/** Maps the answer of `/api/ask` to the state of the question box. Any error code without its own message keeps the plain message of the API client. */
export function askView(result: ApiResult<AskAnswer>): AskView {
  if (!result.ok) return { kind: "problem", message: ASK_PROBLEMS[result.error.code as keyof typeof ASK_PROBLEMS] ?? result.error.message };
  const text = result.data.answer;
  if (text === REFUSAL_ANSWER) return { kind: "refused", text };
  return { kind: "answer", text, credit: !!result.data.attribution };
}

/** Plain words for an error of the browser speech recognition, or null when the user stopped it. */
export function voiceProblem(error: string): string | null {
  if (error === "aborted") return null;
  if (error === "not-allowed" || error === "service-not-allowed") return "The microphone is off for this site. Type your question instead.";
  if (error === "no-speech") return "We did not hear a question. Try again.";
  return "Voice input stopped. Type your question instead.";
}
