/**
 * HTTP handlers for `/api/upload/init`, `/api/upload/chunk` and `/api/upload/complete`.
 *
 * These are plain handler factories (not wired into `app.ts` here — the app wires them
 * in one place). Every call requires an authenticated `users` session with
 * `media:upload` and a valid CSRF token, exactly like the JSON-RPC dispatcher; the
 * chunk body itself is raw bytes, so it is not JSON-RPC.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { hasGrant, loadGrants } from "../auth/rbac";
import { findSession, SESSION_COOKIE, safeEqual } from "../auth/sessions";
import { articleImageOptimizer } from "../media/optimize";
import type { AppServices } from "../rpc/core";
import { readCookie } from "../rpc/core";
import { abortUpload, completeUpload, initUpload, writeChunk } from "./chunked";

/** Uploads root derived from the database location (sibling `storage/uploads`). */
export function defaultUploadsRoot(databaseUrl: string): string {
  if (databaseUrl.startsWith("sqlite://")) {
    const dir = databaseUrl.slice("sqlite://".length).split("/").slice(0, -1).join("/");
    return join(dir || "storage", "uploads");
  }
  return join("storage", "uploads");
}

/** Dependencies of the upload handlers. */
export interface UploadHandlerDeps extends AppServices {
  uploadsRoot: string;
}

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function requireUploader(req: Request, deps: UploadHandlerDeps): Promise<string> {
  const session = await findSession(deps.db, "users", readCookie(req, SESSION_COOKIE.users));
  if (!session) {
    throw Object.assign(new Error("Authentication required"), { status: 401 });
  }
  if (!safeEqual(req.headers.get("x-csrf-token") ?? "", session.csrfToken)) {
    throw Object.assign(new Error("Invalid CSRF token"), { status: 403 });
  }
  const grants = await loadGrants(deps.db, session.ownerId);
  if (!hasGrant(grants, "media:upload")) {
    throw Object.assign(new Error("Missing grant: media:upload"), { status: 403 });
  }
  return session.ownerId;
}

function errorResponse(error: unknown): Response {
  const status = (error as { status?: number }).status ?? 400;
  return json({ error: (error as Error).message }, status);
}

/**
 * Creates the `/api/upload/*` fetch handler.
 * @param deps - services plus the uploads root directory.
 * @returns a handler returning `null` for paths it does not own.
 */
export function createUploadHandler(deps: UploadHandlerDeps) {
  return async (req: Request): Promise<Response | null> => {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/upload/")) {
      return null;
    }
    try {
      const uploaderId = await requireUploader(req, deps);
      const settings = await deps.settings.get();
      const limits = {
        chunkSizeBytes: settings.chunkSizeKb * 1024,
        maxFileBytes: settings.maxFileSizeMb * 1024 * 1024,
      };
      await mkdir(deps.uploadsRoot, { recursive: true });
      if (url.pathname === "/api/upload/init" && req.method === "POST") {
        const body = (await req.json()) as Record<string, unknown>;
        const session = await initUpload(
          deps.uploadsRoot,
          {
            originalName: String(body.originalName ?? ""),
            mimeType: String(body.mimeType ?? ""),
            mediaType: String(body.mediaType ?? ""),
            uploadContext: String(body.uploadContext ?? ""),
            isPublic: body.isPublic === true,
            totalBytes: Number(body.totalBytes ?? 0),
            uploaderId,
          },
          limits,
        );
        return json({ uploadId: session.id, chunkSizeBytes: session.chunkSizeBytes });
      }
      if (url.pathname === "/api/upload/chunk" && req.method === "POST") {
        const uploadId = url.searchParams.get("uploadId") ?? "";
        const index = Number(url.searchParams.get("index") ?? -1);
        const data = new Uint8Array(await req.arrayBuffer());
        const session = await writeChunk(deps.uploadsRoot, uploadId, index, data);
        return json({ receivedBytes: session.receivedBytes, totalBytes: session.totalBytes });
      }
      if (url.pathname === "/api/upload/complete" && req.method === "POST") {
        const body = (await req.json()) as Record<string, unknown>;
        const media = await completeUpload(
          deps.uploadsRoot,
          deps.db,
          String(body.uploadId ?? ""),
          articleImageOptimizer(deps.uploadsRoot),
        );
        return json({ media });
      }
      if (url.pathname === "/api/upload/abort" && req.method === "POST") {
        const body = (await req.json()) as Record<string, unknown>;
        await abortUpload(deps.uploadsRoot, String(body.uploadId ?? ""));
        return json({ ok: true });
      }
      return json({ error: "Not found" }, 404);
    } catch (error) {
      return errorResponse(error);
    }
  };
}
