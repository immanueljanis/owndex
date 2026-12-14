/**
 * The answer of `/api/ask` for a refusal or an empty answer from the model.
 * It lives in its own module with no server import, so the web client can compare an answer with it and show the refusal state.
 */
export const REFUSAL_ANSWER = "I can only explain this company's data, and I can't help with that question.";
