import { JPEG_QUALITY, encodeWithin, type Size } from "./scan.ts";

let thumbCanvas: HTMLCanvasElement | null = null;

/**
 * The current frame of a playing video as a small grayscale picture, one byte per pixel, for the scene check of the live
 * scan. It reuses one canvas. It is null while the video has no picture yet.
 */
export function grayThumb(video: HTMLVideoElement, size: Size): Uint8Array | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  thumbCanvas ??= document.createElement("canvas");
  thumbCanvas.width = size.width;
  thumbCanvas.height = size.height;
  const ctx = thumbCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, size.width, size.height);
  const { data } = ctx.getImageData(0, 0, size.width, size.height);
  return Uint8Array.from({ length: size.width * size.height }, (_, i) => (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000);
}

/** Draws an image or a video frame on a canvas and returns base64 JPEG, longest edge at most 1024 px. */
export function toBase64(source: CanvasImageSource, width: number, height: number): string | null {
  return encodeWithin(width, height, (w, h) => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")?.drawImage(source, 0, 0, w, h);
    return canvas.toDataURL("image/jpeg", JPEG_QUALITY).split(",")[1] ?? "";
  });
}

/** The current frame of a playing video as base64 JPEG. It is null while the video has no picture yet. */
export function frameBase64(video: HTMLVideoElement): string | null {
  return toBase64(video, video.videoWidth, video.videoHeight);
}

/** A photo file as base64 JPEG. It is null when the browser cannot decode the file. It never throws. */
export async function fileBase64(file: File): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file);
    try {
      return toBase64(bitmap, bitmap.width, bitmap.height);
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}
