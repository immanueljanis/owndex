"use client";

import Link from "next/link";
import { useEffect } from "react";
import { fileBase64 } from "../../../lib/client/photo.ts";
import { CAMERA_COPY } from "../../../lib/client/scan.ts";
import { useCamera } from "../../../lib/client/use-camera.ts";
import { useDetect } from "../../../lib/client/use-detect.ts";
import { FindBox } from "./FindBox.tsx";
import { DetectResult, ErrorNote } from "./Results.tsx";
import { NameLink, PhotoButton } from "./Ways.tsx";

const FIND = "/app/find";

/**
 * The scan screen. The rear camera takes one frame per tap on the shutter. A photo file takes the same path.
 * While a request runs, the shutter is hidden and a status shows. The camera stops when the answer shows
 * and when the page closes. When the camera is blocked or missing, the name search, the sample names and the
 * upload take its place.
 */
export function ScanScreen() {
  const cam = useCamera();
  const det = useDetect();
  const { phase } = det.state;
  const busy = phase === "busy";
  const { stop } = cam;

  useEffect(() => {
    if (phase === "done") stop();
  }, [phase, stop]);

  const onFile = (file: File) => void det.run(() => fileBase64(file));

  if (det.state.phase === "done") {
    const again = () => {
      det.reset();
      cam.resume();
    };
    return <DetectResult result={det.state.result} onAgain={again} againLabel="Scan again" onFile={onFile} findHref={FIND} />;
  }

  const problem = cam.state === "denied" || cam.state === "none" || cam.state === "insecure" ? cam.state : null;

  return (
    <div className="fade">
      <div className="pg-head">
        <h1>
          Point at something <em>you buy.</em>
        </h1>
        <p className="sub">A can, a logo, an app. We find the company that owns it.</p>
      </div>
      <div className="split scan-split">
        <div className="l">
          <div className={problem ? "cam off" : "cam"}>
            <video ref={cam.videoRef} playsInline muted autoPlay hidden={cam.state !== "on"} />
            {cam.state === "off" && (
              <div className="cam-empty">
                <svg viewBox="0 0 24 24" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
                  <circle cx="12" cy="13" r="3.5" />
                </svg>
                <div className="cam-title">Use your camera to scan</div>
                <div className="cam-sub">Your browser will ask for camera access. We only look for brands.</div>
                {!busy && (
                  <button type="button" className="btn blue cam-btn" onClick={() => void cam.start()}>
                    Turn on camera
                  </button>
                )}
              </div>
            )}
            {cam.state === "asking" && (
              <div className="cam-empty">
                <div className="spin cam-spin" />
                <div>Waiting for camera access…</div>
                <div className="cam-sub">Tap Allow in the browser box.</div>
              </div>
            )}
            {problem && (
              <div className="cam-empty">
                <svg viewBox="0 0 24 24" strokeLinecap="round" aria-hidden="true">
                  <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
                  <path d="M3 3l18 18" />
                </svg>
                <div className="cam-title">{CAMERA_COPY[problem].title}</div>
                <div className="cam-sub">{CAMERA_COPY[problem].body}</div>
              </div>
            )}
            {cam.state === "on" && (
              <>
                <div className="frame">
                  <i />
                  <i />
                  <i />
                  <i />
                  {busy && <span className="sweep" />}
                </div>
                {!busy && <p className="hint">Fit one brand in the frame</p>}
                {!busy && <button type="button" className="shutter" aria-label="Scan this" onClick={() => void det.run(cam.capture)} />}
              </>
            )}
            {busy && (
              <div className="status" role="status">
                <i />
                Looking for a brand…
              </div>
            )}
          </div>
          {det.state.phase === "error" && <ErrorNote error={det.state.error} findHref={FIND} />}
          <div className="m-only">
            {problem ? (
              <FindBox onFile={onFile} busy={busy} />
            ) : (
              <>
                <div className="ways">
                  <NameLink href={FIND} />
                  <PhotoButton onFile={onFile} disabled={busy}>
                    Use a photo
                  </PhotoButton>
                </div>
                <Link className="link" href={FIND}>
                  No camera? Try a name →
                </Link>
              </>
            )}
          </div>
        </div>
        <aside className="r d-only card side">
          <h2>
            No camera? <em>No problem.</em>
          </h2>
          <p className="sub">Type a company you buy from, like Nike or Starbucks. A photo of a logo or a pack works too.</p>
          <FindBox onFile={onFile} busy={busy} />
        </aside>
      </div>
    </div>
  );
}
