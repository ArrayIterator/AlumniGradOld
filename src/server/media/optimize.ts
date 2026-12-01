/**
 * Article-only server-side image optimization with `sharp` (SKILL §5).
 *
 * `sharp` runs **only** for `upload_context = 'article'` and `media_type = 'images'`;
 * certificate templates, raw attachments and documents are never resized, re-encoded
 * or stripped. Processing is strictly via disk file paths (never a `Buffer` in the JS
 * heap), inside a bounded queue of at most 2 concurrent jobs. `sharp` is initialized
 * once with `cache(false)` and `concurrency(1)`; every image is auto-oriented with
 * `.rotate()` (which also strips EXIF GPS data) and written as WebP variants
 * (`thumb` 320 px, `medium` 960 px, both width-constrained, never upscaled).
 */
import { mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Sharp } from "sharp";

/** WebP variant widths (long edge is never upscaled). */
export const IMAGE_VARIANTS = { thumb: 320, medium: 960 } as const;
/** Maximum input pixels accepted (`limitInputPixels`). */
export const MAX_INPUT_PIXELS = 40_000_000;
/** Maximum concurrent `sharp` jobs. */
export const MAX_CONCURRENT_JOBS = 2;

/** Result of optimizing one article image. */
export interface OptimizedImage {
  /** JSON-encoded `{ thumb: <path>, medium: <path> }` (paths relative to the uploads root). */
  variants: string;
  width: number;
  height: number;
}

let sharpReady = false;
let running = 0;
const queue: (() => void)[] = [];

/** One-time global `sharp` configuration; idempotent. */
async function ensureSharp(): Promise<typeof import("sharp").default> {
  const mod = await import("sharp");
  const sharp = mod.default as unknown as typeof import("sharp").default;
  if (!sharpReady) {
    sharp.cache(false);
    sharp.concurrency(1);
    sharpReady = true;
  }
  return sharp;
}

function acquire(): Promise<void> {
  if (running < MAX_CONCURRENT_JOBS) {
    running += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => queue.push(resolve));
}

function release(): void {
  running -= 1;
  const next = queue.shift();
  if (next) {
    running += 1;
    next();
  }
}

/**
 * Optimizes one article image on disk.
 * @param inputPath - absolute path of the uploaded original (never modified).
 * @param variantsRoot - absolute directory the variant files are written under.
 * @param mediaId - used to name the variant files.
 * @returns variant paths (relative to `variantsRoot`'s parent uploads root — callers
 *   pass the uploads root and join the returned names) plus the original dimensions.
 * @throws when the input is not a decodable image or exceeds `MAX_INPUT_PIXELS`.
 */
export async function optimizeArticleImage(
  inputPath: string,
  variantsRoot: string,
  mediaId: string,
): Promise<OptimizedImage> {
  const sharp = await ensureSharp();
  await acquire();
  try {
    const pipeline = sharp(inputPath, { sequentialRead: true, limitInputPixels: MAX_INPUT_PIXELS });
    const meta = await pipeline.metadata();
    if (!meta.width || !meta.height || !meta.format) {
      throw new Error("Uploaded file is not a decodable image.");
    }
    await mkdir(variantsRoot, { recursive: true });
    const out: Record<string, string> = {};
    for (const [name, width] of Object.entries(IMAGE_VARIANTS)) {
      const file = join(variantsRoot, `${mediaId}-${name}.webp`);
      await sharp(inputPath, { sequentialRead: true, limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize({ width, withoutEnlargement: true })
        .webp({ quality: 82 })
        .toFile(file);
      out[name] = file;
    }
    return { variants: JSON.stringify(out), width: meta.width, height: meta.height };
  } finally {
    release();
  }
}

/**
 * Builds the optimizer callback expected by `completeUpload`: writes variants next to
 * the original file, under `<original-dir>/variants/`, and returns variant paths
 * relative to the uploads root.
 */
export function articleImageOptimizer(
  uploadsRoot: string,
): (inputPath: string, mediaId: string) => Promise<OptimizedImage> {
  return async (inputPath, mediaId) => {
    const variantsDir = join(dirname(inputPath), "variants");
    const optimized = await optimizeArticleImage(inputPath, variantsDir, mediaId);
    const relative = JSON.parse(optimized.variants) as Record<string, string>;
    const relPaths: Record<string, string> = {};
    for (const [name, abs] of Object.entries(relative)) {
      relPaths[name] = abs.slice(uploadsRoot.length + 1);
    }
    return { ...optimized, variants: JSON.stringify(relPaths) };
  };
}

/** Byte size of a file, or `null` when it does not exist. */
export async function fileSize(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size;
  } catch {
    return null;
  }
}

/** Re-exported for tests that assert the global `sharp` configuration. */
export type { Sharp };
