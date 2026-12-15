import { useCallback, useRef, useState } from "react";
import type { DetectResponse } from "@owndex/core/detect.ts";
import { post, type ApiError } from "./api.ts";
import { UNREADABLE, scanOf } from "./scan.ts";
import { addScan } from "./scans.ts";

export type DetectState =
  | { phase: "idle" }
  | { phase: "busy" }
  | { phase: "done"; result: DetectResponse }
  | { phase: "error"; error: ApiError };

/**
 * Sends one photo to `/api/detect`. `run` takes a function that returns the base64 JPEG, so a camera frame is read at the
 * moment of the tap. A call while another one runs is ignored. A result with a stock match goes into the scan history.
 */
export function useDetect() {
  const [state, setState] = useState<DetectState>({ phase: "idle" });
  const running = useRef(false);

  const run = useCallback(async (image: () => string | null | Promise<string | null>) => {
    if (running.current) return;
    running.current = true;
    setState({ phase: "busy" });
    try {
      const base64 = await image();
      if (!base64) {
        setState({ phase: "error", error: UNREADABLE });
        return;
      }
      const r = await post<DetectResponse>("/api/detect", { image: { base64, mediaType: "image/jpeg" } });
      if (!r.ok) {
        setState({ phase: "error", error: r.error });
        return;
      }
      setState({ phase: "done", result: r.data });
      const scan = scanOf(r.data);
      if (scan) addScan(scan);
    } catch {
      setState((s) => (s.phase === "busy" ? { phase: "error", error: UNREADABLE } : s));
    } finally {
      running.current = false;
    }
  }, []);

  const reset = useCallback(() => setState({ phase: "idle" }), []);

  return { state, run, reset };
}
