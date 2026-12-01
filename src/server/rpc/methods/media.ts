/** `media.*`: panel media library (list, signed keys, delete). Upload itself is HTTP (`/api/upload/*`). */

import { type Db, fromDbTime, toNumber } from "../../db";
import { signAttachmentKeyFor } from "../../media/signing";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { bool, int, paging, str } from "../params";

type P = Record<string, unknown>;

async function mediaRow(db: Db, id: string): Promise<Record<string, unknown> | null> {
  const rows: Record<string, unknown>[] = await db.sql`SELECT * FROM media WHERE id = ${id}`;
  return rows[0] ?? null;
}

/** Media methods. */
export const mediaMethods: RpcRegistry = {
  "media.list": method<P>({
    auth: "users",
    grant: "media:read",
    async handler(p, ctx) {
      const { limit, offset } = paging(p);
      const type = typeof p.mediaType === "string" ? p.mediaType : undefined;
      const context = typeof p.uploadContext === "string" ? p.uploadContext : undefined;
      const isPublic = p.isPublic === undefined ? undefined : p.isPublic === true;
      const where = ctx.db.sql`WHERE 1 = 1
        ${type ? ctx.db.sql`AND media_type = ${type}` : ctx.db.sql``}
        ${context ? ctx.db.sql`AND upload_context = ${context}` : ctx.db.sql``}
        ${isPublic === undefined ? ctx.db.sql`` : ctx.db.sql`AND is_public = ${isPublic ? 1 : 0}`}`;
      const rows: Record<string, unknown>[] = await ctx.db.sql`
        SELECT id, storage_path, original_name, mime_type, media_type, upload_context, is_public,
          byte_size, sha256, width, height, alt_text, variants, created_at FROM media ${where}
        ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`;
      const [count] = await ctx.db.sql`SELECT COUNT(*) AS n FROM media ${where}`;
      return {
        items: rows.map((r) => {
          let variants: unknown = null;
          try {
            variants = r.variants ? JSON.parse(String(r.variants)) : null;
          } catch {
            variants = null;
          }
          return {
            id: String(r.id),
            storagePath: String(r.storage_path),
            originalName: String(r.original_name),
            mimeType: String(r.mime_type),
            mediaType: String(r.media_type),
            uploadContext: String(r.upload_context),
            isPublic: Number(r.is_public) === 1,
            byteSize: toNumber(r.byte_size),
            sha256: String(r.sha256),
            width: r.width === null ? null : Number(r.width),
            height: r.height === null ? null : Number(r.height),
            altText: (r.alt_text as string | null) ?? null,
            variants,
            createdAt: fromDbTime(r.created_at),
          };
        }),
        total: toNumber(count?.n),
      };
    },
  }),

  "media.sign": method<P>({
    auth: "users",
    grant: "media:read",
    async handler(p, ctx) {
      const id = str(p, "id", 36);
      const ttl = int(p, "ttlSeconds", 60, 3600, 300);
      const media = await mediaRow(ctx.db, id);
      if (!media) {
        throw new RpcError(RPC_ERRORS.notFound, "Media not found");
      }
      const key = signAttachmentKeyFor(ctx.config.appSecret, id, ttl);
      return { url: `/attachments/${String(media.storage_path)}?key=${key}`, expiresIn: ttl };
    },
  }),

  "media.delete": method<P>({
    auth: "users",
    grant: "media:delete",
    async handler(p, ctx) {
      const id = str(p, "id", 36);
      const media = await mediaRow(ctx.db, id);
      if (!media) {
        throw new RpcError(RPC_ERRORS.notFound, "Media not found");
      }
      const used = await ctx.db.sql`
        SELECT COUNT(*) AS n FROM articles WHERE cover_media_id = ${id}
        UNION ALL SELECT COUNT(*) FROM events WHERE cover_media_id = ${id}`;
      const inUse = (used as { n: unknown }[]).some((r) => toNumber(r.n) > 0);
      if (inUse && !bool(p, "force", false)) {
        throw new RpcError(RPC_ERRORS.conflict, "Media is used as a cover; pass force to delete anyway");
      }
      await ctx.db.sql`DELETE FROM media WHERE id = ${id}`;
      return { ok: true, storagePath: String(media.storage_path) };
    },
  }),
};
