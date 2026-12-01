/**
 * Serving files under `/attachments/<pub|priv>/…` (SKILL §5).
 *
 * - Public media (`is_public = 1`) are served directly.
 * - Private media require a valid, unexpired `?key=` HMAC signature for the media id;
 *   anything else gets `403`. The storage path in the URL is never trusted to reach
 *   outside the uploads root (traversal is rejected before any file access).
 * - `?variant=thumb|medium` serves a WebP variant of an article image when one exists.
 * - `?download=1` forces `Content-Disposition: attachment` with the sanitized original
 *   filename; otherwise files are served inline.
 */
import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import type { Db } from "../db";
import { verifyAttachmentKey } from "./signing";

/** Variants an article image may have. */
export const ATTACHMENT_VARIANTS = ["thumb", "medium"] as const;
/** Variant name. */
export type AttachmentVariant = (typeof ATTACHMENT_VARIANTS)[number];

/** A media row as needed for serving. */
export interface MediaRow {
  id: string;
  storagePath: string;
  originalName: string;
  mimeType: string;
  isPublic: boolean;
  sha256: string;
  variants: string | null;
}

/** Loads a media row by its storage path. */
export async function findMediaByPath(db: Db, storagePath: string): Promise<MediaRow | null> {
  const rows: Record<string, unknown>[] = await db.sql`
    SELECT id, storage_path, original_name, mime_type, is_public, sha256, variants
    FROM media WHERE storage_path = ${storagePath}`;
  const r = rows[0];
  if (!r) {
    return null;
  }
  return {
    id: String(r.id),
    storagePath: String(r.storage_path),
    originalName: String(r.original_name),
    mimeType: String(r.mime_type),
    isPublic: Number(r.is_public) === 1,
    sha256: String(r.sha256),
    variants: (r.variants as string | null) ?? null,
  };
}

/** Sanitizes a filename for `Content-Disposition` (strips path separators and controls). */
export function sanitizeFilename(name: string): string {
  const cleaned = [...name]
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return '/\\:*?"<>|'.includes(ch) || code < 0x20 ? "_" : ch;
    })
    .join("");
  return cleaned.slice(0, 200) || "download";
}

/**
 * Resolves a requested attachment to an absolute file inside the uploads root.
 * @returns the absolute path, or `null` when the path escapes the root.
 */
export function resolveAttachmentFile(uploadsRoot: string, storagePath: string): string | null {
  const target = normalize(join(uploadsRoot, storagePath));
  if (target !== uploadsRoot && !target.startsWith(`${uploadsRoot}/`)) {
    return null;
  }
  return target;
}

/**
 * Serves one attachment request.
 * @param uploadsRoot - absolute `storage/uploads` directory.
 * @param storagePath - path after `/attachments/`, for example `pub/2026/12/01/images/<id>.webp`.
 * @param query - URL query parameters (`variant`, `key`, `download`).
 * @returns the file response, or a `403`/`404` response.
 */
export async function serveAttachment(
  db: Db,
  uploadsRoot: string,
  appSecret: string,
  storagePath: string,
  query: URLSearchParams,
): Promise<Response> {
  const media = await findMediaByPath(db, storagePath);
  if (!media) {
    return new Response("Not found", { status: 404 });
  }
  if (!media.isPublic && !verifyAttachmentKey(appSecret, media.id, query.get("key"))) {
    return new Response("Forbidden: a valid signed key is required for private media.", { status: 403 });
  }
  let filePath = resolveAttachmentFile(uploadsRoot, storagePath);
  let mime = media.mimeType;
  const variant = query.get("variant");
  if (variant !== null) {
    if (!ATTACHMENT_VARIANTS.includes(variant as AttachmentVariant)) {
      return new Response("Unknown variant", { status: 400 });
    }
    const variants = media.variants ? (JSON.parse(media.variants) as Record<string, string>) : {};
    const variantPath = variants[variant];
    if (!variantPath) {
      return new Response("Variant not available", { status: 404 });
    }
    filePath = resolveAttachmentFile(uploadsRoot, variantPath);
    mime = "image/webp";
  }
  if (!filePath) {
    return new Response("Not found", { status: 404 });
  }
  let bytes: Uint8Array;
  try {
    bytes = await readFile(filePath);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const headers: Record<string, string> = {
    "content-type": mime,
    "cache-control": media.isPublic ? "public, max-age=31536000, immutable" : "private, no-store",
  };
  if (query.get("download") === "1") {
    headers["content-disposition"] = `attachment; filename="${sanitizeFilename(media.originalName)}"`;
  }
  return new Response(Buffer.from(bytes), { headers });
}

/** Public URL of a stored media file (private files still need a signed `?key=`). */
export function attachmentUrl(storagePath: string): string {
  return `/attachments/${storagePath}`;
}
