/**
 * Certificate storage, template-canvas validation, HMAC verification and PDF rendering.
 *
 * A certificate is issued from a valid (non-revoked) QR ticket and a
 * `certificate_templates` row whose `layout` is a JSON canvas: X/Y coordinates are
 * normalized `0–1000` units, resolved against an A4-landscape page at render time.
 * The `certificates` table carries no signature column, so verification recomputes
 * an HMAC-SHA256 over the stored row with the server `appSecret` and compares it
 * against a caller-supplied signature when one is present.
 *
 * Issued PDFs are persisted, not just returned: {@link persistCertificatePdf}
 * writes the PDF to `storage/uploads/priv/YYYY/MM/DD/documents/<uuidv7>.pdf`
 * (SKILL §5 layout, `media_type` `documents`, `upload_context` `certificate`),
 * inserts a `media` row, and links it from `certificates.file_media_id`
 * (a column that already existed in migration 0001 but was never written).
 * Private certificates are served only through the existing `/attachments/*`
 * signed-URL path (`media.sign` mints the `?key=`); nothing here serves files.
 *
 * Security invariants: template layouts are validated before any render (unknown
 * `{{…}}` keys and out-of-range coordinates are rejected); a certificate can never
 * be issued twice for the same ticket; verification never reveals whether a
 * forged number exists beyond `valid: false`.
 */
import { createHash, createHmac } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { toBuffer as qrToBuffer } from "qrcode";
import type { Translator } from "../../shared/theme";
import type { Db } from "../db";
import { fromDbTime, newId, toDbTime, toNumber } from "../db";
import { attachmentUrl } from "../media/attachments";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import { finalStoragePath } from "../upload/chunked";
import { msg } from "./i18n";

/** Template field keys the canvas editor may place. */
export const CERTIFICATE_FIELD_KEYS = [
  "{{participant_name}}",
  "{{event_title}}",
  "{{cert_no}}",
  "{{qr_code}}",
] as const;
/** A placeable template field key. */
export type CertificateFieldKey = (typeof CERTIFICATE_FIELD_KEYS)[number];

/** One placed field on the template canvas (coordinates are 0–1000 normalized units). */
export interface CertificateField {
  key: CertificateFieldKey;
  x: number;
  y: number;
  size: number;
  align: "left" | "center" | "right";
}

/** A parsed certificate template layout. */
export interface CertificateLayout {
  width: number;
  height: number;
  fields: CertificateField[];
}

/** A certificate template row. */
export interface CertificateTemplate {
  id: string;
  name: string;
  backgroundMediaId: string | null;
  layout: CertificateLayout;
}

/** A stored certificate as exposed to callers. */
export interface Certificate {
  id: string;
  certNumber: string;
  templateId: string;
  templateName: string;
  eventId: string | null;
  eventTitle: string | null;
  ticketId: string | null;
  participantName: string;
  userId: string | null;
  memberId: string | null;
  issuedAt: string | null;
  revokedAt: string | null;
  /** HMAC-SHA256 over the stored row (recomputed, never persisted). */
  signature: string;
  /** `media` row holding the persisted PDF, or `null` for certificates issued before persistence. */
  fileMediaId: string | null;
  /** `/attachments/…` URL of the persisted PDF (unsigned — use `media.sign` for private files), or `null` when no PDF is stored. */
  pdfUrl: string | null;
}

/** Values substituted into a template canvas. */
export interface CertificateValues {
  participantName: string;
  eventTitle: string;
  certNo: string;
  /** URL encoded in the `{{qr_code}}` field. */
  verifyUrl: string;
}

/** A field resolved to absolute page points, ready to draw. */
export interface ResolvedField {
  key: CertificateFieldKey;
  text: string;
  x: number;
  y: number;
  size: number;
  align: "left" | "center" | "right";
}

/** Opaque cursor for created-at/ID pagination (`base64url` JSON). */
export interface CursorPage {
  limit: number;
  cursor: string | null;
}

/**
 * Encodes a pagination cursor from the last row seen.
 * @param createdAt - ISO 8601 UTC timestamp of the last row.
 * @param id - primary key of the last row.
 * @returns an opaque cursor string.
 */
export function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ t: createdAt, id }), "utf8").toString("base64url");
}

/**
 * Decodes a pagination cursor.
 * @param cursor - opaque cursor from a previous page, or `null` for the first page.
 * @param t - module translator for the error message, or `undefined` for the English source key.
 * @returns the decoded `{ createdAt, id }`, or `null` for the first page.
 * @throws `invalidParams` when the cursor is malformed.
 */
export function decodeCursor(
  cursor: string | null,
  t?: Translator,
): { createdAt: string; id: string } | null {
  if (cursor === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as Record<string, unknown>).t !== "string" ||
      typeof (parsed as Record<string, unknown>).id !== "string" ||
      Number.isNaN(Date.parse((parsed as Record<string, unknown>).t as string))
    ) {
      throw new Error("bad cursor");
    }
    return {
      createdAt: (parsed as Record<string, unknown>).t as string,
      id: (parsed as Record<string, unknown>).id as string,
    };
  } catch {
    throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: cursor is malformed"), {
      field: "cursor",
    });
  }
}

/**
 * Builds the `nextCursor` for a page fetched with `limit + 1` rows, or `null`
 * when the page is exhausted. The cursor points at the last row of the page
 * itself, never at the extra probe row.
 * @param page - fetched rows (up to `limit + 1`), each carrying `createdAt` and `id`.
 * @param limit - requested page size.
 * @returns the cursor for the next page, or `null`.
 */
export function nextCursorFor<T extends { id: string; createdAt: string | null }>(
  page: readonly T[],
  limit: number,
): string | null {
  if (page.length <= limit) {
    return null;
  }
  const last = page[limit - 1];
  if (!last?.createdAt) {
    return null;
  }
  return encodeCursor(last.createdAt, last.id);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Validates a raw template layout (parsed JSON or a JSON string).
 * @param raw - untrusted layout value from the `certificate_templates.layout` column.
 * @param t - module translator for error messages, or `undefined` for the English source keys.
 * @returns the parsed layout.
 * @throws `invalidParams` when the layout is malformed, a coordinate is not a finite
 * number in `0–1000`, a field key is unknown, or a font size is out of range.
 */
export function validateLayout(raw: unknown, t?: Translator): CertificateLayout {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid template layout: not valid JSON"), {
        field: "layout",
      });
    }
  }
  if (!isRecord(parsed)) {
    throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid template layout: must be an object"), {
      field: "layout",
    });
  }
  const width = parsed.width;
  const height = parsed.height;
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0 || width > 5000) {
    throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid template layout: width must be 1–5000"), {
      field: "layout",
    });
  }
  if (typeof height !== "number" || !Number.isFinite(height) || height <= 0 || height > 5000) {
    throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid template layout: height must be 1–5000"), {
      field: "layout",
    });
  }
  if (!Array.isArray(parsed.fields)) {
    throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid template layout: fields must be an array"), {
      field: "layout",
    });
  }
  const fields: CertificateField[] = parsed.fields.map((entry: unknown, i: number) => {
    if (!isRecord(entry)) {
      throw new RpcError(
        RPC_ERRORS.invalidParams,
        msg(t, "Invalid template layout: field {{index}} must be an object", { index: i }),
        { field: "layout" },
      );
    }
    const key = entry.key;
    if (typeof key !== "string" || !(CERTIFICATE_FIELD_KEYS as readonly string[]).includes(key)) {
      throw new RpcError(
        RPC_ERRORS.invalidParams,
        msg(t, "Invalid template layout: field {{index}} key must be one of {{keys}}", {
          index: i,
          keys: CERTIFICATE_FIELD_KEYS.join(", "),
        }),
        { field: "layout" },
      );
    }
    for (const axis of ["x", "y"] as const) {
      const value = entry[axis];
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1000) {
        throw new RpcError(
          RPC_ERRORS.invalidParams,
          msg(t, "Invalid template layout: field {{index}} {{axis}} must be a number in 0–1000", {
            index: i,
            axis,
          }),
          { field: "layout" },
        );
      }
    }
    const size = entry.size === undefined ? 24 : entry.size;
    if (typeof size !== "number" || !Number.isFinite(size) || size < 6 || size > 120) {
      throw new RpcError(
        RPC_ERRORS.invalidParams,
        msg(t, "Invalid template layout: field {{index}} size must be 6–120", { index: i }),
        { field: "layout" },
      );
    }
    const align = entry.align === undefined ? "center" : entry.align;
    if (align !== "left" && align !== "center" && align !== "right") {
      throw new RpcError(
        RPC_ERRORS.invalidParams,
        msg(t, "Invalid template layout: field {{index}} align must be left, center or right", { index: i }),
        { field: "layout" },
      );
    }
    return { key: key as CertificateFieldKey, x: entry.x as number, y: entry.y as number, size, align };
  });
  return { width, height, fields };
}

/**
 * Resolves template fields to absolute page points for a rendered certificate.
 * Canvas `y` grows downwards from the top edge; PDF `y` grows upwards from the
 * bottom edge, so the vertical coordinate is flipped.
 * @param layout - validated template layout.
 * @param values - values substituted for each `{{…}}` key.
 * @returns resolved placements in page points.
 */
export function renderCertificateData(layout: CertificateLayout, values: CertificateValues): ResolvedField[] {
  const byKey: Record<CertificateFieldKey, string> = {
    "{{participant_name}}": values.participantName,
    "{{event_title}}": values.eventTitle,
    "{{cert_no}}": values.certNo,
    "{{qr_code}}": values.verifyUrl,
  };
  return layout.fields.map((f) => ({
    key: f.key,
    text: byKey[f.key],
    x: (f.x / 1000) * layout.width,
    y: layout.height - (f.y / 1000) * layout.height,
    size: f.size,
    align: f.align,
  }));
}

/**
 * Computes the verification HMAC for a certificate row.
 * @param secret - server `appSecret`; never persisted or returned unhashed.
 * @param certNumber - public certificate number.
 * @param participantName - name stored on the certificate.
 * @param eventId - event id, or `null` for event-less certificates.
 * @param issuedAt - ISO 8601 UTC issue timestamp.
 * @returns lowercase hex HMAC-SHA256.
 */
export function certificateHmac(
  secret: string,
  certNumber: string,
  participantName: string,
  eventId: string | null,
  issuedAt: string | null,
): string {
  return createHmac("sha256", secret)
    .update([certNumber, participantName, eventId ?? "", issuedAt ?? ""].join("|"), "utf8")
    .digest("hex");
}

/**
 * Generates a real A4-landscape PDF for a certificate: text fields are drawn with
 * an embedded Helvetica font and the `{{qr_code}}` field is rendered as a QR image
 * of the verification URL (never a placeholder image or text).
 * @param layout - validated template layout (its width/height are the page size in points).
 * @param values - values substituted for each `{{…}}` key.
 * @returns the PDF bytes.
 */
export async function generateCertificatePdf(
  layout: CertificateLayout,
  values: CertificateValues,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([layout.width, layout.height]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const field of renderCertificateData(layout, values)) {
    if (field.key === "{{qr_code}}") {
      const png = await qrToBuffer(field.text, { type: "png", width: 160, margin: 1 });
      const image = await doc.embedPng(png);
      const size = Math.min(field.size * 4, 160);
      page.drawImage(image, { x: field.x - size / 2, y: field.y - size / 2, width: size, height: size });
      continue;
    }
    const useFont = field.key === "{{participant_name}}" ? bold : font;
    const textWidth = useFont.widthOfTextAtSize(field.text, field.size);
    const x =
      field.align === "center"
        ? field.x - textWidth / 2
        : field.align === "right"
          ? field.x - textWidth
          : field.x;
    page.drawText(field.text, {
      x,
      y: field.y - field.size / 2,
      size: field.size,
      font: useFont,
      color: rgb(0.1, 0.1, 0.1),
    });
  }
  return doc.save();
}

const certSelect = (db: Db) => db.sql`SELECT c.*, t.name AS template_name, e.title AS event_title,
    m.storage_path AS file_storage_path
  FROM certificates c JOIN certificate_templates t ON t.id = c.template_id
  LEFT JOIN events e ON e.id = c.event_id
  LEFT JOIN media m ON m.id = c.file_media_id`;

function toCertificate(r: Record<string, unknown>, secret: string): Certificate {
  const issuedAt = fromDbTime(r.issued_at);
  const fileStoragePath = (r.file_storage_path as string | null) ?? null;
  return {
    id: String(r.id),
    certNumber: String(r.cert_number),
    templateId: String(r.template_id),
    templateName: String(r.template_name),
    eventId: (r.event_id as string | null) ?? null,
    eventTitle: (r.event_title as string | null) ?? null,
    ticketId: (r.ticket_id as string | null) ?? null,
    participantName: String(r.participant_name),
    userId: (r.user_id as string | null) ?? null,
    memberId: (r.member_id as string | null) ?? null,
    issuedAt,
    revokedAt: fromDbTime(r.revoked_at),
    signature: certificateHmac(
      secret,
      String(r.cert_number),
      String(r.participant_name),
      (r.event_id as string | null) ?? null,
      issuedAt,
    ),
    fileMediaId: (r.file_media_id as string | null) ?? null,
    pdfUrl: fileStoragePath === null ? null : attachmentUrl(fileStoragePath),
  };
}

/**
 * Loads a template by id and validates its stored layout.
 * @param t - module translator for layout errors, or `undefined` for the English source keys.
 * @returns the template, or `null` when missing.
 * @throws `invalidParams` when the stored layout is malformed.
 */
export async function getTemplate(db: Db, id: string, t?: Translator): Promise<CertificateTemplate | null> {
  const rows = await db.sql`SELECT * FROM certificate_templates WHERE id = ${id}`;
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    return null;
  }
  return {
    id: String(row.id),
    name: String(row.name),
    backgroundMediaId: (row.background_media_id as string | null) ?? null,
    layout: validateLayout(row.layout, t),
  };
}

/** Filters for {@link listCertificates}. */
export interface CertificateFilter extends CursorPage {
  eventId?: string | undefined;
  templateId?: string | undefined;
  revoked?: boolean | undefined;
}

/**
 * Lists certificates newest first with cursor pagination.
 * @param t - module translator for the cursor error, or `undefined` for the English source key.
 * @returns `{ items, nextCursor, total }`.
 */
export async function listCertificates(db: Db, secret: string, f: CertificateFilter, t?: Translator) {
  const cursor = decodeCursor(f.cursor, t);
  const where = db.sql`WHERE 1 = 1
    ${f.eventId ? db.sql`AND c.event_id = ${f.eventId}` : db.sql``}
    ${f.templateId ? db.sql`AND c.template_id = ${f.templateId}` : db.sql``}
    ${f.revoked === undefined ? db.sql`` : f.revoked ? db.sql`AND c.revoked_at IS NOT NULL` : db.sql`AND c.revoked_at IS NULL`}
    ${cursor ? db.sql`AND (c.issued_at < ${toDbTime(new Date(cursor.createdAt))} OR (c.issued_at = ${toDbTime(new Date(cursor.createdAt))} AND c.id < ${cursor.id}))` : db.sql``}`;
  // Fetch one extra row: a full page proves nothing about exhaustion, the extra row does.
  const rows = await db.sql`${certSelect(db)} ${where}
    ORDER BY c.issued_at DESC, c.id DESC LIMIT ${f.limit + 1}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM certificates c ${where}`;
  const page = (rows as Record<string, unknown>[]).map((r) => toCertificate(r, secret));
  const items = page.slice(0, f.limit);
  // Certificates order by issued_at (there is no created_at column); the cursor encodes it.
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: page.length <= f.limit || !last?.issuedAt ? null : encodeCursor(last.issuedAt, last.id),
    total: toNumber(count?.n),
  };
}

/**
 * Loads one certificate by id.
 * @returns the certificate, or `null` when missing.
 */
export async function getCertificate(db: Db, secret: string, id: string): Promise<Certificate | null> {
  const rows = await db.sql`${certSelect(db)} WHERE c.id = ${id}`;
  return rows[0] ? toCertificate(rows[0] as Record<string, unknown>, secret) : null;
}

/**
 * Loads one certificate by its public number.
 * @returns the certificate, or `null` when missing.
 */
export async function getCertificateByNumber(
  db: Db,
  secret: string,
  certNumber: string,
): Promise<Certificate | null> {
  const rows = await db.sql`${certSelect(db)} WHERE c.cert_number = ${certNumber}`;
  return rows[0] ? toCertificate(rows[0] as Record<string, unknown>, secret) : null;
}

/** Input for {@link issueCertificate}. */
export interface IssueCertificateInput {
  ticketId: string;
  templateId: string;
  /** Overrides the ticket holder's display name (e.g. a spelling correction). */
  participantName: string | null;
}

/** A PDF persisted to `media` for a certificate. */
export interface PersistedCertificatePdf {
  /** `media` row id (also the `certificates.file_media_id` value). */
  mediaId: string;
  /** SKILL §5 storage path, e.g. `priv/2026/12/01/documents/<uuidv7>.pdf`. */
  storagePath: string;
  /** PDF byte size. */
  byteSize: number;
  /** Lowercase hex SHA-256 of the exact bytes written. */
  sha256: string;
}

/**
 * Persists a certificate PDF to disk and the `media` table, and links it from
 * `certificates.file_media_id`. The PDF is private (`is_public = 0`, served only
 * via `/attachments/*` with a signed `?key=`), `media_type` is `documents` and
 * `upload_context` is `certificate`, per SKILL §5.
 *
 * Idempotent: when the certificate already links a media row, that row is
 * returned unchanged and no second file or row is written, so a retry or a
 * re-issue path can never orphan or duplicate the PDF.
 * @param uploadsRoot - absolute `storage/uploads` directory.
 * @param uploaderId - staff user id recorded as `media.uploaded_by`, or `null`.
 * @returns the persisted media identity.
 * @throws when the file cannot be written or either database write fails; on
 * failure any file or row this call created is removed, so no orphan is left.
 */
export async function persistCertificatePdf(
  db: Db,
  uploadsRoot: string,
  input: { certificateId: string; certNumber: string; pdf: Uint8Array; uploaderId: string | null },
): Promise<PersistedCertificatePdf> {
  const existing = await db.sql`SELECT c.file_media_id AS file_media_id, m.storage_path AS storage_path,
      m.byte_size AS byte_size, m.sha256 AS sha256
    FROM certificates c LEFT JOIN media m ON m.id = c.file_media_id WHERE c.id = ${input.certificateId}`;
  const existingRow = existing[0] as Record<string, unknown> | undefined;
  if (!existingRow) {
    throw new Error("Certificate not found for PDF persistence");
  }
  if (typeof existingRow.file_media_id === "string") {
    return {
      mediaId: existingRow.file_media_id,
      storagePath: String(existingRow.storage_path),
      byteSize: Number(existingRow.byte_size),
      sha256: String(existingRow.sha256),
    };
  }
  const mediaId = newId();
  const now = new Date();
  const storagePath = finalStoragePath(false, "documents", mediaId, "pdf", now);
  const absolute = join(uploadsRoot, storagePath);
  const digest = createHash("sha256").update(input.pdf).digest("hex");
  // Cert numbers contain slashes (`OG/CERT/2026/1234`); flatten them for a filename.
  const originalName = `${input.certNumber.replaceAll("/", "-")}.pdf`;
  let fileWritten = false;
  let rowInserted = false;
  try {
    await mkdir(join(uploadsRoot, storagePath.split("/").slice(0, -1).join("/")), { recursive: true });
    await writeFile(absolute, Buffer.from(input.pdf));
    fileWritten = true;
    await db.sql`INSERT INTO media (id, storage_path, original_name, mime_type, media_type,
        upload_context, is_public, byte_size, sha256, width, height, variants, uploaded_by, created_at)
      VALUES (${mediaId}, ${storagePath}, ${originalName}, 'application/pdf', 'documents',
        'certificate', 0, ${input.pdf.byteLength}, ${digest},
        ${null}, ${null}, ${null}, ${input.uploaderId}, ${toDbTime(now)})`;
    rowInserted = true;
    await db.sql`UPDATE certificates SET file_media_id = ${mediaId}
      WHERE id = ${input.certificateId} AND file_media_id IS NULL`;
  } catch (error) {
    if (rowInserted) {
      await db.sql`DELETE FROM media WHERE id = ${mediaId}`.catch(() => undefined);
    }
    if (fileWritten) {
      await rm(absolute, { force: true }).catch(() => undefined);
    }
    throw error;
  }
  return { mediaId, storagePath, byteSize: input.pdf.byteLength, sha256: digest };
}

/**
 * Issues a certificate from a valid ticket. The participant name defaults to the
 * ticket holder's display name; the certificate number is `OG/CERT/YYYY/NNNN`.
 * @param verifyUrlBase - public base URL used to build the verification URL embedded in the PDF QR code.
 * @param t - module translator for error messages, or `undefined` for the English source keys.
 * @param opts - when `uploadsRoot` is given, the rendered PDF is persisted via
 * {@link persistCertificatePdf} (and linked as `fileMediaId`/`pdfUrl`); without
 * it the PDF is only returned, as before. `uploaderId` is recorded on the media row.
 * @returns the stored certificate plus the rendered PDF bytes.
 * @throws `notFound` when the ticket or template is missing, `conflict` when the
 * ticket is revoked/checked-in state is unsuitable or already has a certificate.
 */
export async function issueCertificate(
  db: Db,
  secret: string,
  input: IssueCertificateInput,
  verifyUrlBase: string,
  t?: Translator,
  opts?: { uploadsRoot?: string; uploaderId?: string | null },
): Promise<{ certificate: Certificate; pdf: Uint8Array }> {
  const template = await getTemplate(db, input.templateId, t);
  if (!template) {
    throw new RpcError(RPC_ERRORS.notFound, msg(t, "Certificate template not found"));
  }
  const tickets = await db.sql`SELECT t.*, u.display_name AS user_name, m.display_name AS member_name,
      e.title AS event_title FROM tickets t
    LEFT JOIN users u ON u.id = t.user_id LEFT JOIN members m ON m.id = t.member_id
    LEFT JOIN events e ON e.id = t.event_id WHERE t.id = ${input.ticketId}`;
  const ticket = tickets[0] as Record<string, unknown> | undefined;
  if (!ticket) {
    throw new RpcError(RPC_ERRORS.notFound, msg(t, "Ticket not found"));
  }
  if (String(ticket.status) === "revoked") {
    throw new RpcError(RPC_ERRORS.conflict, msg(t, "Ticket is revoked and cannot receive a certificate"));
  }
  const existing =
    await db.sql`SELECT id FROM certificates WHERE ticket_id = ${input.ticketId} AND revoked_at IS NULL`;
  if (existing.length) {
    throw new RpcError(RPC_ERRORS.conflict, msg(t, "Ticket already has a certificate"), {
      field: "ticketId",
    });
  }
  const participantName =
    input.participantName ??
    String((ticket.user_name as string | null) ?? (ticket.member_name as string | null) ?? "");
  if (!participantName) {
    throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: ticket has no holder name"), {
      field: "ticketId",
    });
  }
  const year = new Date().getUTCFullYear();
  let certNumber = "";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = `OG/CERT/${year}/${String(1000 + Math.floor(Math.random() * 9000))}`;
    const clash = await db.sql`SELECT id FROM certificates WHERE cert_number = ${candidate}`;
    if (!clash.length) {
      certNumber = candidate;
      break;
    }
  }
  if (!certNumber) {
    throw new RpcError(RPC_ERRORS.conflict, msg(t, "Could not allocate a certificate number"));
  }
  const id = newId();
  const now = new Date();
  const eventId = (ticket.event_id as string | null) ?? null;
  await db.sql`INSERT INTO certificates (id, cert_number, template_id, event_id, ticket_id, participant_name,
      user_id, member_id, issued_at)
    VALUES (${id}, ${certNumber}, ${template.id}, ${eventId}, ${input.ticketId}, ${participantName},
      ${(ticket.user_id as string | null) ?? null}, ${(ticket.member_id as string | null) ?? null},
      ${toDbTime(now)})`;
  const certificate = await getCertificate(db, secret, id);
  if (!certificate) {
    throw new Error("Certificate vanished after issue");
  }
  const values: CertificateValues = {
    participantName,
    eventTitle: String((ticket.event_title as string | null) ?? ""),
    certNo: certNumber,
    verifyUrl: `${verifyUrlBase.replace(/\/$/, "")}/verify/${encodeURIComponent(certNumber)}`,
  };
  const pdf = await generateCertificatePdf(template.layout, values);
  if (opts?.uploadsRoot !== undefined) {
    try {
      await persistCertificatePdf(db, opts.uploadsRoot, {
        certificateId: id,
        certNumber,
        pdf,
        uploaderId: opts.uploaderId ?? null,
      });
    } catch (error) {
      // Issuance is all-or-nothing: a certificate without its stored PDF must
      // not survive, or the next issue attempt would be blocked by the
      // duplicate check while the file is missing.
      await db.sql`DELETE FROM certificates WHERE id = ${id}`;
      throw error;
    }
    const persisted = await getCertificate(db, secret, id);
    if (!persisted) {
      throw new Error("Certificate vanished after PDF persistence");
    }
    return { certificate: persisted, pdf };
  }
  return { certificate, pdf };
}

/** Result of {@link verifyCertificate}. */
export interface CertificateVerification {
  valid: boolean;
  certNumber: string;
  participantName: string | null;
  eventTitle: string | null;
  issuedAt: string | null;
  revokedAt: string | null;
  /** True only when a supplied signature matched the recomputed HMAC. */
  verifiedByHmac: boolean;
}

/**
 * Verifies a certificate by its public number. Without a signature this checks
 * existence and non-revocation only; with a signature it additionally requires
 * the HMAC over the stored row to match, so a forged number or tampered row
 * fails even when the number exists.
 * @param signature - optional hex HMAC supplied by the verifier; `null` skips the HMAC check.
 * @returns the verification outcome (never throws for an unknown number).
 */
export async function verifyCertificate(
  db: Db,
  secret: string,
  certNumber: string,
  signature: string | null,
): Promise<CertificateVerification> {
  const cert = await getCertificateByNumber(db, secret, certNumber);
  if (!cert || cert.revokedAt !== null) {
    return {
      valid: false,
      certNumber,
      participantName: cert?.participantName ?? null,
      eventTitle: cert?.eventTitle ?? null,
      issuedAt: cert?.issuedAt ?? null,
      revokedAt: cert?.revokedAt ?? null,
      verifiedByHmac: false,
    };
  }
  if (signature === null) {
    return {
      valid: true,
      certNumber,
      participantName: cert.participantName,
      eventTitle: cert.eventTitle,
      issuedAt: cert.issuedAt,
      revokedAt: null,
      verifiedByHmac: false,
    };
  }
  const expected = certificateHmac(
    secret,
    cert.certNumber,
    cert.participantName,
    cert.eventId,
    cert.issuedAt,
  );
  const ok =
    signature.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(signature, "utf8"), Buffer.from(expected, "utf8"));
  return {
    valid: ok,
    certNumber,
    participantName: cert.participantName,
    eventTitle: cert.eventTitle,
    issuedAt: cert.issuedAt,
    revokedAt: null,
    verifiedByHmac: ok,
  };
}
