import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { DetectResponse } from "@owndex/core/detect.ts";
import { post } from "./api.ts";
import { IDLE_MS, STEADY_GAP_MS, THUMB, TICK_MS, brandsOf, mergeLabels, pauseFor, shouldSend, underCap, type Label, type PauseReason } from "./live-scan.ts";
import { frameBase64, grayThumb } from "./photo.ts";
import { scanOf, type Size } from "./scan.ts";
import { addScan } from "./scans.ts";

const FIRST_LOOK_MS = 600;
const LEAVE_MS = 260;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The live scan of a running camera. While `on` is true, the tab is visible and the scan is not paused, it looks at the
 * camera every 2.5 seconds: two small grayscale thumbnails 300 ms apart. It sends the frame to `/api/detect` only when
 * `shouldSend` says the camera is steady and the scene changed since the last frame sent, at most 12 times in any 60
 * seconds, and never while a request runs. Each request is one paid model call.
 * `labels` follow the latest answer (`mergeLabels`); a brand that the next answer lacks is marked leaving, then removed
 * after its fade. `frame` is the size of the video frame that the boxes of the labels refer to. Each matched brand goes
 * into the scan history. The scan never opens a page.
 * It pauses after 60 seconds without a call to `touch`, `resume` or `scanNow`, while the tab is hidden (and resumes when the
 * tab shows again), and on RATE_LIMITED, BUSY and CONFIG_MISSING, with the reason in `paused`. A paused error forgets the
 * last frame sent, so `resume` scans the same scene again. Another failed request leaves a `note` and keeps that frame as
 * sent, so a failing scene is not sent again until the camera moves. `scanNow` sends the current frame at once, inside the
 * same limit of 12 per minute.
 */
export function useLiveScan(videoRef: RefObject<HTMLVideoElement | null>, on: boolean) {
  const [labels, setLabels] = useState<Label[]>([]);
  const [frame, setFrame] = useState<Size | null>(null);
  const [sending, setSending] = useState(false);
  const [paused, setPaused] = useState<PauseReason | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const lastSent = useRef<Uint8Array | null>(null);
  const sends = useRef<number[]>([]);
  const inFlight = useRef(false);
  const lastTap = useRef(0);
  const alive = useRef(true);

  const send = useCallback(
    async (thumb: Uint8Array | null) => {
      const video = videoRef.current;
      if (!video || inFlight.current) return;
      const now = Date.now();
      if (!underCap(sends.current, now)) {
        setNote("Many scans this minute. The next one starts soon.");
        return;
      }
      const base64 = frameBase64(video);
      if (!base64) return;
      const size = { width: video.videoWidth, height: video.videoHeight };
      inFlight.current = true;
      sends.current = [...sends.current.filter((t) => now - t < 60_000), now];
      lastSent.current = thumb;
      setSending(true);
      try {
        const r = await post<DetectResponse>("/api/detect", { image: { base64, mediaType: "image/jpeg" } });
        if (!alive.current) return;
        if (!r.ok) {
          const reason = pauseFor(r.error.code);
          if (reason) lastSent.current = null;
          setPaused((p) => reason ?? p);
          setNote(reason ? null : "We could not read that frame. Move the camera to try again.");
          return;
        }
        const brands = brandsOf(r.data);
        setNote(null);
        setFrame(size);
        setLabels((previous) => mergeLabels(previous, brands));
        for (const brand of brands) {
          const scan = scanOf(brand);
          if (scan) addScan(scan);
        }
      } finally {
        inFlight.current = false;
        if (alive.current) setSending(false);
      }
    },
    [videoRef],
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    lastTap.current = Date.now();
    if (on) return;
    lastSent.current = null;
    setLabels([]);
    setNote(null);
  }, [on]);

  useEffect(() => {
    if (!on || paused) return;
    let stopped = false;
    let timer = 0;
    const look = async () => {
      if (stopped) return;
      if (document.hidden) {
        setPaused("hidden");
        return;
      }
      if (Date.now() - lastTap.current > IDLE_MS) {
        setPaused("idle");
        return;
      }
      const first = videoRef.current && !inFlight.current ? grayThumb(videoRef.current, THUMB) : null;
      if (first) {
        await wait(STEADY_GAP_MS);
        const second = !stopped && videoRef.current ? grayThumb(videoRef.current, THUMB) : null;
        if (second && shouldSend(first, second, lastSent.current) && underCap(sends.current, Date.now())) void send(second);
      }
      if (!stopped) timer = window.setTimeout(look, TICK_MS);
    };
    timer = window.setTimeout(look, FIRST_LOOK_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [on, paused, send, videoRef]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        setPaused((p) => p ?? "hidden");
        return;
      }
      lastTap.current = Date.now();
      setPaused((p) => (p === "hidden" ? null : p));
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (!labels.some((l) => l.leaving)) return;
    const timer = setTimeout(() => setLabels((current) => current.filter((l) => !l.leaving)), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [labels]);

  const touch = useCallback(() => {
    lastTap.current = Date.now();
  }, []);

  const resume = useCallback(() => {
    lastTap.current = Date.now();
    setNote(null);
    setPaused(null);
  }, []);

  const scanNow = useCallback(() => {
    lastTap.current = Date.now();
    setPaused(null);
    const video = videoRef.current;
    void send(video ? grayThumb(video, THUMB) : null);
  }, [send, videoRef]);

  return { labels, frame, sending, paused, note, touch, resume, scanNow };
}
