import assert from "node:assert/strict";
import { test } from "node:test";
import { REFUSAL_ANSWER } from "@owndex/core/ask-refusal.ts";
import { MESSAGES, type ApiError, type ApiResult } from "./api.ts";
import { ASK_PROBLEMS, askView, checkQuestion, MAX_QUESTION, voiceProblem, type AskAnswer } from "./ask-view.ts";

const ok = (answer: string, attribution?: "Data by CoinGecko API"): ApiResult<AskAnswer> => ({ ok: true, data: { answer, attribution } as AskAnswer });
const fail = (code: ApiError["code"], status = 500): ApiResult<AskAnswer> => ({ ok: false, error: { code, message: MESSAGES[code], status } });

test("a question is 1 to 500 characters after the whitespace is cleaned", () => {
  assert.deepEqual(checkQuestion(""), { question: null, length: 0 });
  assert.deepEqual(checkQuestion(" \n\t "), { question: null, length: 0 });
  assert.deepEqual(checkQuestion("  Is it   doing\nwell? "), { question: "Is it doing well?", length: 17 });
  assert.equal(checkQuestion("a".repeat(MAX_QUESTION)).question, "a".repeat(MAX_QUESTION));
  assert.deepEqual(checkQuestion("a".repeat(MAX_QUESTION + 1)), { question: null, length: MAX_QUESTION + 1 });
  assert.equal(MAX_QUESTION, 500);
});

test("the length counts characters, not UTF-16 units, as the API does", () => {
  const emoji = "\u{1F964}".repeat(MAX_QUESTION);
  assert.equal(checkQuestion(emoji).length, MAX_QUESTION);
  assert.equal(checkQuestion(emoji).question, emoji);
});

test("an answer is shown with the CoinGecko credit when it carries the attribution", () => {
  assert.deepEqual(askView(ok("Coca-Cola is up 2% today.", "Data by CoinGecko API")), { kind: "answer", text: "Coca-Cola is up 2% today.", credit: true });
  assert.deepEqual(askView(ok("Coca-Cola is up 2% today.")), { kind: "answer", text: "Coca-Cola is up 2% today.", credit: false });
});

test("the fixed refusal sentence is the refusal state", () => {
  assert.deepEqual(askView(ok(REFUSAL_ANSWER, "Data by CoinGecko API")), { kind: "refused", text: REFUSAL_ANSWER });
});

test("BUSY, UPSTREAM_ERROR, INVALID_INPUT and CONFIG_MISSING each get their own message", () => {
  assert.deepEqual(askView(fail("BUSY", 503)), { kind: "problem", message: ASK_PROBLEMS.BUSY });
  assert.deepEqual(askView(fail("UPSTREAM_ERROR", 502)), { kind: "problem", message: ASK_PROBLEMS.UPSTREAM_ERROR });
  assert.deepEqual(askView(fail("INVALID_INPUT", 400)), { kind: "problem", message: ASK_PROBLEMS.INVALID_INPUT });
  assert.deepEqual(askView(fail("CONFIG_MISSING", 500)), { kind: "problem", message: ASK_PROBLEMS.CONFIG_MISSING });
  for (const code of Object.keys(ASK_PROBLEMS) as Array<keyof typeof ASK_PROBLEMS>) assert.notEqual(ASK_PROBLEMS[code], MESSAGES[code], code);
});

test("any other error keeps the plain message of the API client", () => {
  assert.deepEqual(askView(fail("RATE_LIMITED", 429)), { kind: "problem", message: MESSAGES.RATE_LIMITED });
  assert.deepEqual(askView(fail("NETWORK", 0)), { kind: "problem", message: MESSAGES.NETWORK });
});

test("a voice error gets plain words, and a stop by the user gets none", () => {
  assert.equal(voiceProblem("aborted"), null);
  assert.match(voiceProblem("not-allowed") ?? "", /microphone is off/);
  assert.match(voiceProblem("service-not-allowed") ?? "", /microphone is off/);
  assert.match(voiceProblem("no-speech") ?? "", /did not hear/);
  assert.match(voiceProblem("network") ?? "", /Type your question/);
});
