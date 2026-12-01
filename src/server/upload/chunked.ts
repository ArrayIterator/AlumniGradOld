/**
 * Chunked upload sessions (`/api/upload/init`, `/api/upload/chunk`, `/api/upload/complete`).
 *
 * A session is a JSON sidecar plus a temp file under `<root>/.uploads/<uploadId>/`; the
 * final file only lands in `storage/uploads/<pub|priv>/YYYY/MM/DD/<media_type>/` once
 * `complete` has verified the total byte size and the sniffed MIME type. Nothing is
 * inserted into the `media` table before that point, so an abandoned upload leaves no
 * orphaned row. Chunk sizes and the maximum file size come from settings
 * (`chunkSizeKb`, `maxFileSizeMb`) and are enforced here, not only in the client.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Db, newId, toDbTime } from "../db";
import { checkMime, type SniffedMime, sniffMime } from "./sniff";

/** Upload contexts allowed by the `media.upload_context` CHECK. */
export const UPLOAD_CONTEXTS = ["article", "certificate", "attachment", "document"] as const;
/** Upload context. */
export type UploadContext = (typeof UPLOAD_CONTEXTS)[number];
/** Media types allowed by the `media.media_type` CHECK. */
export const MEDIA_TYPES = ["images", "documents", "attachments"] as const;
/** Media type. */
export type MediaType = (typeof MEDIA_TYPES)[number];

/** Extension allow-list per media type (lowercase, without the dot). */
export const ALLOWED_EXTENSIONS: Record<MediaType, readonly string[]> = {
  images: ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp", "tiff", "ico", "heic", "heif", "jfif"],
  documents: ["pdf", "txt", "md", "markdown", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv"],
  attachments: ["zip", "txt", "png", "jpg", "jpeg", "webp", "gz", "tar", "tgz", "7z", "rar"],
};

/** MIME allow-list per media type. */
export const ALLOWED_MIMES: Record<MediaType, readonly string[]> = {
  images: [
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/avif",
    "image/svg+xml",
    "image/bmp",
    "image/tiff",
    "image/x-icon",
    "image/heic",
    "image/heif",
  ],
  documents: [
    "application/pdf",
    "text/plain",
    "text/markdown",
    "text/x-markdown",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "text/csv",
  ],
  attachments: [
    "application/zip",
    "text/plain",
    "image/png",
    "image/jpeg",
    "image/webp",
    "application/gzip",
    "application/x-tar",
    "application/x-7z-compressed",
    "application/vnd.rar",
  ],
};

/** Chunk size limits: at least 256 KiB, at most 64 MiB per chunk. */
export const CHUNK_SIZE_LIMITS = {
  minBytes: 256 * 1024,
  maxBytes: 64 * 1024 * 1024,
} as const;

/** Limits enforced for every upload, taken from settings. */
export interface UploadLimits {
  chunkSizeBytes: number;
  maxFileBytes: number;
}

/** Persistent state of one upload session (the sidecar JSON). */
export interface UploadSession {
  id: string;
  originalName: string;
  mimeType: string;
  mediaType: MediaType;
  uploadContext: UploadContext;
  isPublic: boolean;
  totalBytes: number;
  chunkSizeBytes: number;
  receivedBytes: number;
  chunks: number[];
  uploaderId: string | null;
  createdAt: string;
}

const sessionDir = (root: string, id: string): string => join(root, ".uploads", id);
const sessionFile = (root: string, id: string): string => join(sessionDir(root, id), "session.json");
const tempFile = (root: string, id: string): string => join(sessionDir(root, id), "data.bin");

async function readSession(root: string, id: string): Promise<UploadSession | null> {
  try {
    return JSON.parse(await readFile(sessionFile(root, id), "utf8")) as UploadSession;
  } catch {
    return null;
  }
}

async function writeSession(root: string, session: UploadSession): Promise<void> {
  await mkdir(sessionDir(root, session.id), { recursive: true });
  await writeFile(sessionFile(root, session.id), JSON.stringify(session), "utf8");
}

/**
 * Validates an upload declaration and opens a session.
 * @throws `Error` with a user-facing message when the declaration is invalid.
 */
export async function initUpload(
  root: string,
  input: {
    originalName: string;
    mimeType: string;
    mediaType: string;
    uploadContext: string;
    isPublic: boolean;
    totalBytes: number;
    uploaderId: string | null;
  },
  limits: UploadLimits,
): Promise<UploadSession> {
  if (!MEDIA_TYPES.includes(input.mediaType as MediaType)) {
    throw new Error("Unknown media_type.");
  }
  if (!UPLOAD_CONTEXTS.includes(input.uploadContext as UploadContext)) {
    throw new Error("Unknown upload_context.");
  }
  const mediaType = input.mediaType as MediaType;
  const ext = input.originalName.split(".").at(-1)?.toLowerCase() ?? "";
  if (!input.originalName.includes(".") || !ALLOWED_EXTENSIONS[mediaType].includes(ext)) {
    throw new Error(`Extension .${ext} is not allowed for ${mediaType}.`);
  }
  const mime = input.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ALLOWED_MIMES[mediaType].includes(mime)) {
    throw new Error(`MIME type ${mime} is not allowed.`);
  }
  if (!Number.isInteger(input.totalBytes) || input.totalBytes < 1 || input.totalBytes > limits.maxFileBytes) {
    throw new Error(`File size must be 1–${limits.maxFileBytes} bytes.`);
  }
  if (
    limits.chunkSizeBytes < CHUNK_SIZE_LIMITS.minBytes ||
    limits.chunkSizeBytes > CHUNK_SIZE_LIMITS.maxBytes
  ) {
    throw new Error("Configured chunk size is out of range.");
  }
  const session: UploadSession = {
    id: newId(),
    originalName: input.originalName.slice(0, 255),
    mimeType: mime,
    mediaType,
    uploadContext: input.uploadContext as UploadContext,
    isPublic: input.isPublic,
    totalBytes: input.totalBytes,
    chunkSizeBytes: limits.chunkSizeBytes,
    receivedBytes: 0,
    chunks: [],
    uploaderId: input.uploaderId,
    createdAt: new Date().toISOString(),
  };
  await writeSession(root, session);
  await writeFile(tempFile(root, session.id), new Uint8Array(0));
  return session;
}

/**
 * Appends one chunk. Chunks must arrive in order: chunk `n` is only accepted when
 * bytes `0..n*chunkSize` are already present, so a missing or replayed chunk cannot
 * corrupt the file. Non-final chunks must be exactly `chunkSizeBytes` long.
 * @returns the session after the chunk.
 * @throws when the session is unknown, the chunk is out of order, or a size limit breaks.
 */
export async function writeChunk(
  root: string,
  uploadId: string,
  index: number,
  data: Uint8Array,
): Promise<UploadSession> {
  const session = await readSession(root, uploadId);
  if (!session) {
    throw new Error("Upload session not found.");
  }
  if (!Number.isInteger(index) || index < 0) {
    throw new Error("Chunk index must be a non-negative integer.");
  }
  if (session.chunks.includes(index)) {
    throw new Error(`Chunk ${index} was already received.`);
  }
  const expectedOffset = index * session.chunkSizeBytes;
  if (session.receivedBytes !== expectedOffset) {
    throw new Error(`Chunk ${index} is out of order: expected offset ${expectedOffset}.`);
  }
  const isFinal = expectedOffset + data.byteLength >= session.totalBytes;
  if (!isFinal && data.byteLength !== session.chunkSizeBytes) {
    throw new Error(`Non-final chunk must be exactly ${session.chunkSizeBytes} bytes.`);
  }
  if (expectedOffset + data.byteLength > session.totalBytes) {
    throw new Error("Chunk would exceed the declared file size.");
  }
  const existing = await readFile(tempFile(root, uploadId));
  await writeFile(tempFile(root, uploadId), Buffer.concat([existing, Buffer.from(data)]));
  session.receivedBytes += data.byteLength;
  session.chunks.push(index);
  await writeSession(root, session);
  return session;
}

/** Final storage path for a completed upload (SKILL §5 layout). */
export function finalStoragePath(
  isPublic: boolean,
  mediaType: MediaType,
  id: string,
  ext: string,
  now = new Date(),
): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const scope = isPublic ? "pub" : "priv";
  return `${scope}/${now.getUTCFullYear()}/${pad(now.getUTCMonth() + 1)}/${pad(
    now.getUTCDate(),
  )}/${mediaType}/${id}.${ext}`;
}

/**
 * Verifies a completed upload and moves it into its final location, inserting the
 * `media` row. Byte-size integrity and MIME sniffing are checked here, not on upload.
 * @param optimize - optional article-image optimizer; called only for `article` images.
 * @returns the stored media row (id, storage path, size, SHA-256, variants).
 * @throws when bytes are missing, the size mismatches, or the contents disagree with the declaration.
 */
export async function completeUpload(
  root: string,
  db: Db,
  uploadId: string,
  optimize?: (
    inputPath: string,
    mediaId: string,
  ) => Promise<{ variants: string; width: number; height: number }>,
): Promise<{
  id: string;
  storagePath: string;
  byteSize: number;
  sha256: string;
  variants: string | null;
}> {
  const session = await readSession(root, uploadId);
  if (!session) {
    throw new Error("Upload session not found.");
  }
  if (session.receivedBytes !== session.totalBytes) {
    throw new Error(`Upload incomplete: received ${session.receivedBytes} of ${session.totalBytes} bytes.`);
  }
  const data = await readFile(tempFile(root, uploadId));
  if (data.byteLength !== session.totalBytes) {
    throw new Error("Byte-size integrity check failed.");
  }
  const sniffed: SniffedMime | null = sniffMime(data.subarray(0, 4096));
  const mimeError = checkMime(session.mimeType, sniffed);
  if (mimeError) {
    throw new Error(mimeError);
  }
  const digest = createHash("sha256").update(data).digest("hex");
  const ext = session.originalName.split(".").at(-1)?.toLowerCase() ?? "bin";
  const mediaId = newId();
  const storagePath = finalStoragePath(session.isPublic, session.mediaType, mediaId, ext);
  const absolute = join(root, storagePath);
  await mkdir(join(root, storagePath.split("/").slice(0, -1).join("/")), {
    recursive: true,
  });
  await rename(tempFile(root, uploadId), absolute);
  let variants: string | null = null;
  let width: number | null = null;
  let height: number | null = null;
  if (session.uploadContext === "article" && session.mediaType === "images" && optimize) {
    const optimized = await optimize(absolute, mediaId);
    variants = optimized.variants;
    width = optimized.width;
    height = optimized.height;
  }
  const now = toDbTime(new Date());
  await db.sql`INSERT INTO media (id, storage_path, original_name, mime_type, media_type, upload_context,
      is_public, byte_size, sha256, width, height, variants, uploaded_by, created_at)
    VALUES (${mediaId}, ${storagePath}, ${session.originalName}, ${session.mimeType}, ${session.mediaType},
      ${session.uploadContext}, ${session.isPublic ? 1 : 0}, ${session.totalBytes}, ${digest},
      ${width}, ${height}, ${variants}, ${session.uploaderId}, ${now})`;
  await rm(sessionDir(root, uploadId), { recursive: true, force: true });
  return {
    id: mediaId,
    storagePath,
    byteSize: session.totalBytes,
    sha256: digest,
    variants,
  };
}

/** Removes an abandoned upload session and its temp file. */
export async function abortUpload(root: string, uploadId: string): Promise<void> {
  await rm(sessionDir(root, uploadId), { recursive: true, force: true });
}

/** True when a session directory still exists (used by the sweeper in `main.ts`-style jobs). */
export async function sessionExists(root: string, uploadId: string): Promise<boolean> {
  try {
    await stat(sessionFile(root, uploadId));
    return true;
  } catch {
    return false;
  }
}
