/**
 * Client-side image resizer (SKILL.md §5).
 *
 * Article images are pre-resized in the browser with `OffscreenCanvas` /
 * `createImageBitmap` before chunked upload, so the server never receives a
 * multi-megabyte original for a 960px slot. Certificate templates and raw
 * documents bypass resizing entirely — they must reach the server untouched.
 * All work happens off the main thread's JS heap where possible, and the
 * output is a fresh `File`, never a base64 data URL (the server rejects
 * inline images in article bodies).
 */

/** Upload context of the file being resized. */
export type ResizeContext = "article" | "certificate" | "document" | "attachment";

/** Long-edge targets: article images get `medium` (960px) at most. */
export const RESIZE_LIMITS = {
  /** Long edge of the `medium` variant. */
  medium: 960,
  /** Long edge of the `thumb` variant. */
  thumb: 320,
  /** Largest input the browser is asked to decode (SKILL.md §5 parity). */
  maxInputPixels: 40_000_000,
} as const;

/** Pure resize decision, unit-testable without any browser API. */
export interface ResizePlan {
  /** `true` when the file should be resized before upload. */
  resize: boolean;
  /** Target long edge in pixels (only meaningful when `resize` is true). */
  targetLongEdge: number;
  /** Human-readable reason, for logs and toasts. */
  reason: string;
}

/**
 * Computes the target dimensions for an image of the given size.
 * @param width - source width in pixels.
 * @param height - source height in pixels.
 * @param targetLongEdge - desired long edge (default `RESIZE_LIMITS.medium`).
 * @returns the `[width, height]` to encode, aspect-preserving, never upscaled.
 */
export function targetDimensions(
  width: number,
  height: number,
  targetLongEdge: number = RESIZE_LIMITS.medium,
): [number, number] {
  const longEdge = Math.max(width, height);
  if (longEdge <= targetLongEdge) {
    return [width, height];
  }
  const scale = targetLongEdge / longEdge;
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

/**
 * Decides whether a file should be pre-resized.
 * @param file - candidate upload (`type` and `size` are read, the bytes are not).
 * @param context - upload context; only `article` images are ever resized.
 * @returns the resize plan.
 */
export function planResize(file: { type: string; size: number }, context: ResizeContext): ResizePlan {
  if (context !== "article") {
    return {
      resize: false,
      targetLongEdge: RESIZE_LIMITS.medium,
      reason: `context ${context} bypasses resizing`,
    };
  }
  if (!file.type.startsWith("image/")) {
    return { resize: false, targetLongEdge: RESIZE_LIMITS.medium, reason: "not an image" };
  }
  if (file.type === "image/svg+xml" || file.type === "image/gif") {
    return { resize: false, targetLongEdge: RESIZE_LIMITS.medium, reason: `${file.type} is kept as-is` };
  }
  return { resize: true, targetLongEdge: RESIZE_LIMITS.medium, reason: "article image pre-resize" };
}

/**
 * Pre-resizes an article image to at most 960px on its long edge.
 * @param file - source image file.
 * @param context - upload context; anything other than `article` returns `file` untouched.
 * @returns the original file when no resize applies, otherwise a new WebP `File`.
 * @throws {Error} when the image cannot be decoded or exceeds the pixel limit.
 */
export async function resizeImageFile(file: File, context: ResizeContext): Promise<File> {
  const plan = planResize(file, context);
  if (!plan.resize) {
    return file;
  }
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") {
    throw new Error("Browser does not support OffscreenCanvas image resizing");
  }
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > RESIZE_LIMITS.maxInputPixels) {
      throw new Error("Image exceeds the 40,000,000 pixel input limit");
    }
    const [width, height] = targetDimensions(bitmap.width, bitmap.height, plan.targetLongEdge);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (ctx === null) {
      throw new Error("Could not obtain a 2d canvas context");
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.85 });
    const base = file.name.replace(/\.[^.]+$/, "");
    return new File([blob], `${base}.webp`, { type: "image/webp", lastModified: file.lastModified });
  } finally {
    bitmap.close();
  }
}
