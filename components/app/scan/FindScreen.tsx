"use client";

import Link from "next/link";
import { fileBase64 } from "../../../lib/client/photo.ts";
import { useDetect } from "../../../lib/client/use-detect.ts";
import { FindBox } from "./FindBox.tsx";
import { DetectResult, ErrorNote } from "./Results.tsx";

/** The name search page: a field with live results, three sample names and a photo upload. */
export function FindScreen() {
  const det = useDetect();
  const onFile = (file: File) => void det.run(() => fileBase64(file));

  if (det.state.phase === "done") {
    return <DetectResult result={det.state.result} onAgain={det.reset} againLabel="Back to search" onFile={onFile} />;
  }

  return (
    <div className="fade narrow">
      <Link className="link back" href="/app">
        ← Back to camera
      </Link>
      <div className="pg-head">
        <h1>
          Find a <em>brand.</em>
        </h1>
        <p className="sub">Type a company you buy from, like Nike or Starbucks. A photo of a logo or a pack works too.</p>
      </div>
      <FindBox onFile={onFile} busy={det.state.phase === "busy"} />
      {det.state.phase === "busy" && (
        <p className="note find-busy" role="status">
          <span className="spin sm" />
          Looking for a brand…
        </p>
      )}
      {det.state.phase === "error" && <ErrorNote error={det.state.error} />}
    </div>
  );
}
