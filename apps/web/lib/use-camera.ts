import { useCallback, useEffect, useRef, useState } from "react";
import { frameBase64 } from "./photo.ts";
import { cameraFailure } from "./scan.ts";

export type CameraState = "off" | "asking" | "on" | "denied" | "none" | "insecure";

/**
 * The rear camera of the phone. `videoRef` goes on a `<video>` that stays in the page while the camera may be on.
 * `start` asks for access and `stop` frees the camera. `resume` starts again only when the camera was on before.
 * `capture` returns the current frame as base64 JPEG.
 * The camera stops on unmount. An access answer that comes after `stop` or after unmount is stopped at once.
 */
export function useCamera() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const alive = useRef(true);
  const wasOn = useRef(false);
  const epoch = useRef(0);
  const [state, setState] = useState<CameraState>("off");

  const release = useCallback(() => {
    epoch.current++;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const stop = useCallback(() => {
    release();
    setState((s) => (s === "on" || s === "asking" ? "off" : s));
  }, [release]);

  const start = useCallback(async () => {
    if (streamRef.current) return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setState("insecure");
      return;
    }
    const mine = ++epoch.current;
    setState("asking");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    } catch (err) {
      if (alive.current && epoch.current === mine) setState(cameraFailure(err));
      return;
    }
    if (!alive.current || epoch.current !== mine) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    streamRef.current = stream;
    wasOn.current = true;
    setState("on");
  }, []);

  const resume = useCallback(() => {
    if (wasOn.current) void start();
  }, [start]);

  const capture = useCallback((): string | null => (videoRef.current ? frameBase64(videoRef.current) : null), []);

  useEffect(() => {
    const video = videoRef.current;
    if (state === "on" && video && streamRef.current && video.srcObject !== streamRef.current) video.srcObject = streamRef.current;
  }, [state]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      release();
    };
  }, [release]);

  return { videoRef, state, start, stop, resume, capture };
}
