"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { post } from "../../../lib/api.ts";
import { askView, checkQuestion, MAX_QUESTION, voiceProblem, type AskAnswer, type AskView } from "../../../lib/ask-view.ts";
import { CoinGeckoCredit } from "../../CoinGeckoCredit.tsx";
import "./ask.css";

/** The part of the browser speech recognition that the question box uses. TypeScript's DOM types do not declare it. */
type Recognition = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: SpeechRecognitionResultList }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

/** The speech recognition of the browser under its standard or its WebKit name, or null where the browser has none. */
function recognitionClass(): (new () => Recognition) | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const NO_SUBSCRIBE = () => () => {};

/** Questions that the brand data can answer, one tap each, for people who do not know what to ask. */
const SUGGESTIONS = ["Is it doing well this year?", "What if I had bought a year ago?", "Is it easy to sell later?"];

/** Stops any answer that the browser reads aloud. */
function stopSpeaking(): void {
  if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
}

/** Reads `text` aloud with the speech synthesis of the browser, where it has one. */
function speak(text: string): void {
  if (typeof speechSynthesis === "undefined") return;
  stopSpeaking();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-US";
  speechSynthesis.speak(utterance);
}

const MIC_ICON = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="3" width="6" height="12" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);

function Result({ view }: { view: AskView }) {
  if (view.kind === "problem") return <p className="note warn ask-note">{view.message}</p>;
  if (view.kind === "refused") {
    return (
      <div className="ask-answer ask-refused">
        <p>{view.text}</p>
        <p className="ask-hint">Try a question about the price, the change over a year, or how easy it is to buy and sell.</p>
      </div>
    );
  }
  return (
    <div className="ask-answer">
      <p>{view.text}</p>
      {view.credit && (
        <p className="ask-credit">
          <CoinGeckoCredit link />
        </p>
      )}
    </div>
  );
}

/**
 * A small question box for one brand. It sends one question at a time to `/api/ask` and shows the answer.
 * Where the browser has speech recognition, a microphone button fills the box by voice and asks at once; the answer to a
 * spoken question is read aloud. Where it has none, the button is not shown.
 */
export function AskBox({ id, name }: { id: string; name: string }) {
  const [text, setText] = useState("");
  const [view, setView] = useState<AskView | null>(null);
  const [thinking, setThinking] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  const recognition = useRef<Recognition | null>(null);
  const canListen = useSyncExternalStore(NO_SUBSCRIBE, () => recognitionClass() !== null, () => false);
  const { question, length } = checkQuestion(text);
  const tooLong = length > MAX_QUESTION;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      recognition.current?.abort();
      stopSpeaking();
    };
  }, []);

  async function send(raw: string, spoken: boolean) {
    const asked = checkQuestion(raw).question;
    if (!asked || busy.current) return;
    busy.current = true;
    stopSpeaking();
    setVoiceNote(null);
    setThinking(true);
    setView(null);
    const next = askView(await post<AskAnswer>("/api/ask", { id, question: asked }));
    busy.current = false;
    if (!mounted.current) return;
    setThinking(false);
    setView(next);
    if (spoken && next.kind !== "problem") speak(next.text);
  }

  function toggleVoice() {
    if (recognition.current) {
      recognition.current.stop();
      return;
    }
    const Recognizer = recognitionClass();
    if (!Recognizer || busy.current) return;
    const rec = new Recognizer();
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const said = event.results[0]?.[0]?.transcript ?? "";
      setText(said);
      void send(said, true);
    };
    rec.onerror = (event) => setVoiceNote(voiceProblem(event.error));
    rec.onend = () => {
      recognition.current = null;
      setListening(false);
    };
    setVoiceNote(null);
    try {
      rec.start();
      recognition.current = rec;
      setListening(true);
    } catch {
      setVoiceNote(voiceProblem("start"));
    }
  }

  return (
    <section className="bp-sec ask" aria-labelledby="ask-title">
      <div className="bp-sec-head">
        <h2 id="ask-title">Ask about {name}</h2>
        <p>Ask in your own words, by text or voice. The answer uses the data on this page.</p>
      </div>
      <form
        className="ask-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send(text, false);
        }}
      >
        <div className={`ask-row${tooLong ? " over" : ""}`}>
          <input
            type="text"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Is it doing well?"
            aria-label={`Your question about ${name}`}
            aria-invalid={tooLong}
            aria-describedby="ask-count"
            autoComplete="off"
            enterKeyHint="send"
          />
          {canListen && (
            <button
              type="button"
              className={`ask-mic${listening ? " on" : ""}`}
              onClick={toggleVoice}
              disabled={thinking}
              aria-pressed={listening}
              aria-label={listening ? "Stop listening" : "Ask with your voice"}
            >
              {MIC_ICON}
            </button>
          )}
          <button type="submit" className="ask-go" disabled={!question || thinking || listening}>
            Ask
          </button>
        </div>
        <p id="ask-count" className={`ask-count${tooLong ? " over" : ""}`}>
          {tooLong ? `Too long: ${length} of ${MAX_QUESTION} characters.` : length > MAX_QUESTION - 100 ? `${length} of ${MAX_QUESTION} characters` : ""}
        </p>
      </form>
      {!view && !thinking && !listening && (
        <ul className="ask-try" aria-label="Questions to try">
          {SUGGESTIONS.map((q) => (
            <li key={q}>
              <button
                type="button"
                onClick={() => {
                  setText(q);
                  void send(q, false);
                }}
              >
                {q}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="ask-out" aria-live="polite">
        {listening && <p className="ask-status">Listening. Ask your question now.</p>}
        {voiceNote && <p className="note ask-note">{voiceNote}</p>}
        {thinking && (
          <p className="ask-status">
            <span className="spin sm" aria-hidden="true" />
            Thinking about your question
          </p>
        )}
        {view && <Result view={view} />}
      </div>
      <p className="ask-legal">Answers explain the data only. They are not investment advice.</p>
    </section>
  );
}
