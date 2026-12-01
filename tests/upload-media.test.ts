/** Chunked upload, MIME sniffing, signed attachments, sharp optimization and ticket QR. */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUser } from "../src/server/accounts";
import { findEvent, priceLabel, upcomingEvents } from "../src/server/content/events";
import { newId, toDbTime } from "../src/server/db";
import {
  findMediaByPath,
  resolveAttachmentFile,
  sanitizeFilename,
  serveAttachment,
} from "../src/server/media/attachments";
import { articleImageOptimizer, optimizeArticleImage } from "../src/server/media/optimize";
import {
  checkinTicket,
  qrDataUrl,
  qrSvg,
  signTicket,
  ticketQrPayload,
  verifyTicketQr,
} from "../src/server/media/qr";
import { signAttachmentKey, signAttachmentKeyFor, verifyAttachmentKey } from "../src/server/media/signing";
import {
  abortUpload,
  completeUpload,
  initUpload,
  sessionExists,
  writeChunk,
} from "../src/server/upload/chunked";
import { checkMime, sniffMime } from "../src/server/upload/sniff";
import { DEFAULT_SETTINGS } from "../src/shared/settings";
import { freshDb } from "./server/helpers";

const SECRET = "test-app-secret-that-is-long-enough-1234";
const LIMITS = { chunkSizeBytes: 4, maxFileBytes: 1024 };
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

let root = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "alumnigrad-upload-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("MIME sniffing", () => {
  test("identifies PNG, JPEG, PDF, ZIP and SVG from magic bytes", () => {
    expect(sniffMime(PNG_1X1)).toBe("image/png");
    expect(sniffMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMime(new TextEncoder().encode("%PDF-1.7"))).toBe("application/pdf");
    expect(sniffMime(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe("application/zip");
    expect(sniffMime(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg">'))).toBe(
      "image/svg+xml",
    );
  });

  test("rejects a declared type that disagrees with the contents", () => {
    expect(checkMime("image/png", "image/png")).toBeNull();
    expect(checkMime("image/jpeg", "image/png")).toBe(
      "Declared type image/jpeg does not match the file contents (image/png).",
    );
    expect(checkMime("image/png", null)).toBe("File type could not be identified from its contents.");
  });
});

describe("chunked upload", () => {
  test("init validates extension, MIME and size", async () => {
    await expect(
      initUpload(
        root,
        {
          originalName: "evil.exe",
          mimeType: "application/octet-stream",
          mediaType: "images",
          uploadContext: "article",
          isPublic: true,
          totalBytes: 10,
          uploaderId: null,
        },
        LIMITS,
      ),
    ).rejects.toThrow("Extension .exe is not allowed");
    await expect(
      initUpload(
        root,
        {
          originalName: "big.png",
          mimeType: "image/png",
          mediaType: "images",
          uploadContext: "article",
          isPublic: true,
          totalBytes: 2048,
          uploaderId: null,
        },
        LIMITS,
      ),
    ).rejects.toThrow("File size must be");
  });

  test("chunks must arrive in order, exactly once, and complete verifies integrity", async () => {
    const db = await freshDb();
    try {
      // Chunks are at least 256 KiB by policy, so the fixture is a PNG head + padding.
      const totalBytes = 300 * 1024;
      const data = Buffer.concat([PNG_1X1, Buffer.alloc(totalBytes - PNG_1X1.length)]);
      const chunkSize = 256 * 1024;
      const session = await initUpload(
        root,
        {
          originalName: "dot.png",
          mimeType: "image/png",
          mediaType: "images",
          uploadContext: "article",
          isPublic: true,
          totalBytes,
          uploaderId: null,
        },
        { chunkSizeBytes: chunkSize, maxFileBytes: 1024 * 1024 },
      );
      await expect(writeChunk(root, session.id, 1, data.subarray(chunkSize, chunkSize + 16))).rejects.toThrow(
        "out of order",
      );
      await writeChunk(root, session.id, 0, data.subarray(0, chunkSize));
      await expect(writeChunk(root, session.id, 0, data.subarray(0, chunkSize))).rejects.toThrow(
        "already received",
      );
      await writeChunk(root, session.id, 1, data.subarray(chunkSize));
      const media = await completeUpload(root, db, session.id);
      expect(media.byteSize).toBe(totalBytes);
      expect(media.storagePath).toMatch(/^pub\/\d{4}\/\d{2}\/\d{2}\/images\/[0-9a-f-]+\.png$/);
      const row = await findMediaByPath(db, media.storagePath);
      expect(row?.sha256).toBe(media.sha256);
      expect(await sessionExists(root, session.id)).toBe(false);
    } finally {
      await db.close();
    }
  });

  test("complete rejects a size mismatch and a MIME mismatch", async () => {
    const db = await freshDb();
    try {
      const totalBytes = 300 * 1024;
      const data = Buffer.concat([PNG_1X1, Buffer.alloc(totalBytes - PNG_1X1.length)]);
      const session = await initUpload(
        root,
        {
          originalName: "dot.png",
          mimeType: "image/png",
          mediaType: "images",
          uploadContext: "article",
          isPublic: true,
          totalBytes,
          uploaderId: null,
        },
        { chunkSizeBytes: 256 * 1024, maxFileBytes: 1024 * 1024 },
      );
      await writeChunk(root, session.id, 0, data.subarray(0, 256 * 1024));
      await expect(completeUpload(root, db, session.id)).rejects.toThrow("incomplete");
      const forged = await initUpload(
        root,
        {
          originalName: "fake.png",
          mimeType: "image/png",
          mediaType: "images",
          uploadContext: "article",
          isPublic: true,
          totalBytes: 4,
          uploaderId: null,
        },
        { chunkSizeBytes: 256 * 1024, maxFileBytes: 4096 },
      );
      await writeChunk(root, forged.id, 0, new TextEncoder().encode("%PDF"));
      await expect(completeUpload(root, db, forged.id)).rejects.toThrow("does not match");
      await abortUpload(root, session.id);
      expect(await sessionExists(root, session.id)).toBe(false);
    } finally {
      await db.close();
    }
  });

  test("the optimizer runs only for article images", async () => {
    const db = await freshDb();
    try {
      const session = await initUpload(
        root,
        {
          originalName: "cert.png",
          mimeType: "image/png",
          mediaType: "images",
          uploadContext: "certificate",
          isPublic: false,
          totalBytes: PNG_1X1.length,
          uploaderId: null,
        },
        { chunkSizeBytes: 256 * 1024, maxFileBytes: 4096 },
      );
      await writeChunk(root, session.id, 0, PNG_1X1);
      let called = false;
      const media = await completeUpload(root, db, session.id, async () => {
        called = true;
        return { variants: "{}", width: 1, height: 1 };
      });
      expect(called).toBe(false);
      expect(media.variants).toBeNull();
    } finally {
      await db.close();
    }
  });
});

describe("sharp article optimization", () => {
  test("produces thumb/medium WebP variants without upscaling", async () => {
    const sharp = (await import("sharp")).default;
    const source = join(root, "source.png");
    await sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 37, g: 71, b: 234 } } })
      .png()
      .toFile(source);
    const out = join(root, "variants");
    const result = await optimizeArticleImage(source, out, newId());
    expect(result.width).toBe(640);
    expect(result.height).toBe(400);
    const variants = JSON.parse(result.variants ?? "{}") as Record<string, string>;
    const thumb = await sharp(variants.thumb).metadata();
    const medium = await sharp(variants.medium).metadata();
    expect(thumb.format).toBe("webp");
    expect(thumb.width).toBe(320);
    expect(medium.width).toBe(640); // withoutEnlargement: 960 cap, source is 640 wide
    expect(medium.format).toBe("webp");
  });

  test("articleImageOptimizer returns paths relative to the uploads root", async () => {
    const optimize = articleImageOptimizer(root);
    const source = join(root, "a.png");
    const sharp = (await import("sharp")).default;
    await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      .png()
      .toFile(source);
    const result = await optimize(source, newId());
    const variants = JSON.parse(result.variants ?? "{}") as Record<string, string>;
    expect(variants.thumb).toMatch(/^variants\/[0-9a-f-]+-thumb\.webp$/);
    expect(await readFile(join(root, variants.thumb ?? ""))).toBeTruthy();
  });
});

describe("signed attachments", () => {
  test("sign/verify round-trips, and rejects expired, tampered and foreign keys", () => {
    const key = signAttachmentKeyFor(SECRET, "media-1", 300);
    expect(verifyAttachmentKey(SECRET, "media-1", key)).toBe(true);
    expect(verifyAttachmentKey(SECRET, "media-2", key)).toBe(false);
    expect(verifyAttachmentKey(SECRET, "media-1", `${key}x`)).toBe(false);
    const expired = signAttachmentKey(SECRET, "media-1", Math.floor(Date.now() / 1000) - 10);
    expect(verifyAttachmentKey(SECRET, "media-1", expired)).toBe(false);
    expect(verifyAttachmentKey(SECRET, "media-1", null)).toBe(false);
  });

  test("public media serve directly, private media need a valid key", async () => {
    const db = await freshDb();
    try {
      const pubId = newId();
      const privId = newId();
      const now = toDbTime(new Date());
      await writeFile(join(root, "pub.png"), PNG_1X1);
      await writeFile(join(root, "priv.png"), PNG_1X1);
      await db.sql`INSERT INTO media (id, storage_path, original_name, mime_type, media_type, upload_context, is_public, byte_size, sha256, created_at)
        VALUES (${pubId}, 'pub.png', 'pub.png', 'image/png', 'images', 'article', 1, ${PNG_1X1.length}, 'x', ${now}),
               (${privId}, 'priv.png', 'priv.png', 'image/png', 'images', 'article', 0, ${PNG_1X1.length}, 'y', ${now})`;
      const pub = await serveAttachment(db, root, SECRET, "pub.png", new URLSearchParams());
      expect(pub.status).toBe(200);
      expect(await pub.arrayBuffer().then((b) => b.byteLength)).toBe(PNG_1X1.length);
      expect((await serveAttachment(db, root, SECRET, "priv.png", new URLSearchParams())).status).toBe(403);
      const key = signAttachmentKeyFor(SECRET, privId, 300);
      const authed = await serveAttachment(
        db,
        root,
        SECRET,
        "priv.png",
        new URLSearchParams({ key, download: "1" }),
      );
      expect(authed.status).toBe(200);
      expect(authed.headers.get("content-disposition")).toContain('filename="priv.png"');
      expect((await serveAttachment(db, root, SECRET, "missing.png", new URLSearchParams())).status).toBe(
        404,
      );
      expect(
        (await serveAttachment(db, root, SECRET, "pub.png", new URLSearchParams({ variant: "bogus" })))
          .status,
      ).toBe(400);
      expect(resolveAttachmentFile(root, "../escape.png")).toBeNull();
      expect(sanitizeFilename("../../etc/passwd")).not.toContain("/");
    } finally {
      await db.close();
    }
  });
});

describe("ticket QR HMAC", () => {
  test("payload verifies per event, and check-in is single-use", async () => {
    const db = await freshDb();
    try {
      const eventId = newId();
      const code = "AG-TEST-0001";
      const now = toDbTime(new Date());
      const ownerId = await createUser(
        db,
        {
          email: "ticket@owlgraduation.example",
          username: "ticket",
          displayName: "Ticket",
          password: "correct horse battery",
          status: "active",
          roles: [],
        },
        DEFAULT_SETTINGS,
      );
      await db.sql`INSERT INTO events (id, slug, title, starts_at, audience, capacity, status)
        VALUES (${eventId}, 'test-event', 'Test', ${now}, 'public', 10, 'published')`;
      await db.sql`INSERT INTO tickets (id, code, event_id, user_id, hmac_signature, status)
        VALUES (${newId()}, ${code}, ${eventId}, ${ownerId}, ${signTicket(SECRET, eventId, code)}, 'valid')`;
      const payload = ticketQrPayload(SECRET, eventId, code);
      expect(verifyTicketQr(SECRET, eventId, payload)).toBe(code);
      expect(verifyTicketQr(SECRET, "other-event", payload)).toBeNull();
      expect(verifyTicketQr(SECRET, eventId, `${code}.deadbeef`)).toBeNull();
      expect(await qrSvg(payload)).toContain("<svg");
      expect(await qrDataUrl(payload)).toMatch(/^data:image\/png;base64,/);
      const first = await checkinTicket(db, SECRET, eventId, payload, ownerId);
      expect(first.ok).toBe(true);
      const second = await checkinTicket(db, SECRET, eventId, payload, ownerId);
      expect(second).toEqual({ ok: false, reason: "already_checked_in" });
      expect(await checkinTicket(db, SECRET, eventId, "AG-TEST-0001.forged", ownerId)).toEqual({
        ok: false,
        reason: "invalid_signature",
      });
    } finally {
      await db.close();
    }
  });

  test("revoked tickets are rejected at check-in", async () => {
    const db = await freshDb();
    try {
      const eventId = newId();
      const code = "AG-TEST-0002";
      const now = toDbTime(new Date());
      const ownerId = await createUser(
        db,
        {
          email: "ticket2@owlgraduation.example",
          username: "ticket2",
          displayName: "Ticket",
          password: "correct horse battery",
          status: "active",
          roles: [],
        },
        DEFAULT_SETTINGS,
      );
      await db.sql`INSERT INTO events (id, slug, title, starts_at, audience, capacity, status)
        VALUES (${eventId}, 'test-event-2', 'Test', ${now}, 'public', 10, 'published')`;
      await db.sql`INSERT INTO tickets (id, code, event_id, user_id, hmac_signature, status)
        VALUES (${newId()}, ${code}, ${eventId}, ${ownerId}, ${signTicket(SECRET, eventId, code)}, 'revoked')`;
      expect(
        await checkinTicket(db, SECRET, eventId, ticketQrPayload(SECRET, eventId, code), ownerId),
      ).toEqual({
        ok: false,
        reason: "revoked",
      });
    } finally {
      await db.close();
    }
  });
});

describe("event content: cover media and i18n price label", () => {
  test("public covers resolve, private covers stay empty, prices are localized", async () => {
    const db = await freshDb();
    try {
      const mediaId = newId();
      const eventId = newId();
      const now = toDbTime(new Date());
      const future = toDbTime(new Date(Date.now() + 24 * 60 * 60 * 1000));
      await db.sql`INSERT INTO media (id, storage_path, original_name, mime_type, media_type, upload_context, is_public, byte_size, sha256, created_at)
        VALUES (${mediaId}, 'pub/2026/12/01/images/cover.webp', 'cover.webp', 'image/webp', 'images', 'article', 1, 10, 'x', ${now})`;
      await db.sql`INSERT INTO events (id, slug, title, starts_at, audience, capacity, status, cover_media_id)
        VALUES (${eventId}, 'priced', 'Priced', ${future}, 'public', 10, 'published', ${mediaId})`;
      await db.sql`INSERT INTO ticket_tiers (id, event_id, name, price) VALUES (${newId()}, ${eventId}, 'General', 150000)`;
      const event = await findEvent(db, "priced", "id");
      expect(event?.cover).toBe("/attachments/pub/2026/12/01/images/cover.webp");
      expect(event?.price_label).toMatch(/^Mulai dari Rp/);
      const en = await findEvent(db, "priced", "en");
      expect(en?.price_label).toMatch(/^From IDR/);
      expect(await priceLabel(0, "id")).toBe("");
      const listed = await upcomingEvents(db, "id", 10);
      expect(listed.some((e) => e.slug === "priced")).toBe(true);
    } finally {
      await db.close();
    }
  });
});
