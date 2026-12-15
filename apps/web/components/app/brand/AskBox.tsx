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
 * A chat about one brand. It sends one question at a time to `/api/ask` and keeps the questions and answers of this visit.
 * Where the browser has speech recognition, a microphone button fills the box by voice and asks at once; the answer to a
 * spoken question is read aloud. Where it has none, the button is not shown.
 * It keeps the last 20 turns of this visit in memory only; nothing is stored.
 */
export function AskBox({ id, name }: { id: string; name: string }) {
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<Array<{ q: string; view: AskView }>>([]);
  const [pending, setPending] = useState<string | null>(null);
  const thinking = pending !== null;
  const log = useRef<HTMLDivElement>(null);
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

  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, pending]);

  async function send(raw: string, spoken: boolean) {
    const asked = checkQuestion(raw).question;
    if (!asked || busy.current) return;
    busy.current = true;
    stopSpeaking();
    setVoiceNote(null);
    setPending(asked);
    setText("");
    const next = askView(await post<AskAnswer>("/api/ask", { id, question: asked }));
    busy.current = false;
    if (!mounted.current) return;
    setPending(null);
    setTurns((all) => [...all, { q: asked, view: next }].slice(-20));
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
        <p>By text or voice. Answers come from the data on this page.</p>
      </div>
      <div className="ask-log" ref={log} aria-live="polite">
        {turns.map((turn, i) => (
          <div className="ask-turn" key={i}>
            <p className="ask-me">{turn.q}</p>
            <Result view={turn.view} />
          </div>
        ))}
        {pending && (
          <div className="ask-turn">
            <p className="ask-me">{pending}</p>
            <p className="ask-status ask-typing">
              <span className="spin sm" aria-hidden="true" />
              Thinking
            </p>
          </div>
        )}
        {listening && <p className="ask-status">Listening. Ask your question now.</p>}
        {voiceNote && <p className="note ask-note">{voiceNote}</p>}
        {turns.length === 0 && !thinking && !listening && (
          <ul className="ask-try" aria-label="Questions to try">
            {SUGGESTIONS.map((q) => (
              <li key={q}>
                <button type="button" onClick={() => void send(q, false)}>
                  {q}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <form
        className="ask-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send(text, false);
        }}
      >
        <div className={`ask-box${tooLong ? " over" : ""}`}>
          <textarea
            rows={2}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send(text, false);
              }
            }}
            placeholder={`Ask anything about ${name}`}
            aria-label={`Your question about ${name}`}
            aria-invalid={tooLong}
            aria-describedby="ask-count"
            enterKeyHint="send"
          />
          <div className="ask-acts">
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
            <button type="submit" className="ask-go" disabled={!question || thinking || listening} aria-label="Ask">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 19V5M5 12l7-7 7 7" />
              </svg>
            </button>
          </div>
        </div>
        <p id="ask-count" className={`ask-count${tooLong ? " over" : ""}`}>
          {tooLong ? `Too long: ${length} of ${MAX_QUESTION} characters.` : length > MAX_QUESTION - 100 ? `${length} of ${MAX_QUESTION} characters` : ""}
        </p>
      </form>
    </section>
  );
}
