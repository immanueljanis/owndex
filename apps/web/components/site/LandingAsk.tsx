"use client";

import { useEffect, useRef, useState } from "react";
import { post } from "../../lib/api.ts";
import { askView, checkQuestion, MAX_QUESTION, type AskAnswer, type AskView } from "../../lib/ask-view.ts";

const SUGGESTED = ["How did it do over the past year?", "How many people hold it?", "Is it easy to buy and sell?"];

function Answer({ view }: { view: AskView }) {
  if (view.kind === "problem") return <p className="un-note">{view.message}</p>;
  if (view.kind === "refused") {
    return (
      <>
        <p className="un-a">{view.text}</p>
        <p className="un-note">Try a question about the price, the past year, or how easy it is to buy and sell.</p>
      </>
    );
  }
  return <p className="un-a">{view.text}</p>;
}

/**
 * The question box of the landing page for one brand. Nothing is asked on load: `/api/ask` runs only when the user taps a
 * suggested question or sends one, and only one question runs at a time, so each model call comes from one user action.
 * An answer is kept for the visit, so asking the same question again shows it without a new call. An error is not kept.
 */
export function LandingAsk({ id, name }: { id: string; name: string }) {
  const [text, setText] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const [view, setView] = useState<AskView | null>(null);
  const [thinking, setThinking] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  const answers = useRef(new Map<string, AskView>());
  const { question, length } = checkQuestion(text);
  const tooLong = length > MAX_QUESTION;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function send(raw: string) {
    const q = checkQuestion(raw).question;
    if (!q || busy.current) return;
    setText(q);
    setAsked(q);
    const known = answers.current.get(q);
    if (known) {
      setView(known);
      return;
    }
    busy.current = true;
    setThinking(true);
    setView(null);
    const next = askView(await post<AskAnswer>("/api/ask", { id, question: q }));
    busy.current = false;
    if (!mounted.current) return;
    if (next.kind !== "problem") answers.current.set(q, next);
    setThinking(false);
    setView(next);
  }

  return (
    <div className="un-ask">
      <h3 id="un-ask-title">Ask about {name}</h3>
      <p className="un-sub">Ask in your own words. Answers use the data on its page.</p>
      <div className="un-chips" role="group" aria-labelledby="un-ask-title">
        {SUGGESTED.map((q) => (
          <button key={q} type="button" className={asked === q ? "on" : undefined} disabled={thinking} onClick={() => void send(q)}>
            {q}
          </button>
        ))}
      </div>
      <form
        className={`un-form${tooLong ? " over" : ""}`}
        onSubmit={(event) => {
          event.preventDefault();
          void send(text);
        }}
      >
        <input
          type="text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Or type your own question"
          aria-label={`Your question about ${name}`}
          aria-invalid={tooLong}
          autoComplete="off"
          enterKeyHint="send"
        />
        <button type="submit" disabled={!question || thinking}>
          Ask
        </button>
      </form>
      {tooLong ? <p className="un-note">{`Too long: ${length} of ${MAX_QUESTION} characters.`}</p> : null}
      <div className="un-out" aria-live="polite">
        {asked && (thinking || view) ? <p className="un-q">{asked}</p> : null}
        {thinking ? (
          <p className="un-wait">
            <span className="un-spin" aria-hidden="true" />
            Reading the data
          </p>
        ) : null}
        {view ? <Answer view={view} /> : null}
        {!asked ? <p className="un-idle">Tap a question. The answer takes a few seconds.</p> : null}
      </div>
      <p className="un-legal">Answers explain the data only. They are not investment advice.</p>
    </div>
  );
}
