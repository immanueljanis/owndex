import { JPEG_QUALITY, encodeWithin } from "./scan.ts";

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
