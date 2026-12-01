/**
 * Ticket QR codes (SKILL §7 events). A ticket's QR payload is
 * `<code>.<hmac>` where the HMAC is `HMAC-SHA256(APP_SECRET, "<event_id>:<code>")`,
 * so a forged code fails verification without any database lookup and a code copied
 * to another event fails too. Verification then checks the ticket row (status must
 * be `valid`; `revoked` and already `checked_in` tickets are rejected explicitly).
 */
import { toString as qrToString, toDataURL } from "qrcode";
import { hmacHex, safeEqualHex } from "../auth/crypto";
import type { Db } from "../db";

/** HMAC for one ticket code within one event. */
export function signTicket(secret: string, eventId: string, code: string): string {
  return hmacHex(secret, `${eventId}:${code}`);
}

/** QR payload carried by a ticket (`<code>.<hmac>`). */
export function ticketQrPayload(secret: string, eventId: string, code: string): string {
  return `${code}.${signTicket(secret, eventId, code)}`;
}

/** Verifies a QR payload's HMAC for one event (no database access). */
export function verifyTicketQr(secret: string, eventId: string, payload: string): string | null {
  const dot = payload.lastIndexOf(".");
  if (dot <= 0) {
    return null;
  }
  const code = payload.slice(0, dot);
  const signature = payload.slice(dot + 1);
  return safeEqualHex(signTicket(secret, eventId, code), signature) ? code : null;
}

/** Ticket states that may be checked in. */
export type TicketCheckinResult =
  | { ok: true; ticketId: string; code: string }
  | { ok: false; reason: "invalid_signature" | "not_found" | "revoked" | "already_checked_in" };

/**
 * Verifies a scanned QR payload against the database and, when valid, marks the
 * ticket checked in. The status update is conditional on `status = 'valid'`, so two
 * concurrent scans can only ever check a ticket in once.
 * @param checkedInBy - user performing the scan (recorded on the ticket).
 * @returns the check-in outcome; `reason` distinguishes forged, unknown, revoked
 *   and duplicate scans for the scanner UI.
 */
export async function checkinTicket(
  db: Db,
  secret: string,
  eventId: string,
  payload: string,
  checkedInBy: string,
): Promise<TicketCheckinResult> {
  const code = verifyTicketQr(secret, eventId, payload);
  if (code === null) {
    return { ok: false, reason: "invalid_signature" };
  }
  const rows: Record<string, unknown>[] = await db.sql`
    SELECT id, status FROM tickets WHERE code = ${code} AND event_id = ${eventId}`;
  const ticket = rows[0];
  if (!ticket) {
    return { ok: false, reason: "not_found" };
  }
  if (ticket.status === "revoked") {
    return { ok: false, reason: "revoked" };
  }
  if (ticket.status === "checked_in") {
    return { ok: false, reason: "already_checked_in" };
  }
  const updated = await db.sql`
    UPDATE tickets SET status = 'checked_in', checked_in_at = CURRENT_TIMESTAMP, checked_in_by = ${checkedInBy}
    WHERE id = ${ticket.id} AND status = 'valid'`;
  if (updated.count === 0) {
    return { ok: false, reason: "already_checked_in" };
  }
  return { ok: true, ticketId: String(ticket.id), code };
}

/**
 * Renders a QR payload as an SVG string (for tickets and certificates).
 * @throws when the payload cannot be encoded.
 */
export async function qrSvg(payload: string): Promise<string> {
  return qrToString(payload, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
}

/**
 * Renders a QR payload as a PNG data URL.
 * @throws when the payload cannot be encoded.
 */
export async function qrDataUrl(payload: string): Promise<string> {
  return toDataURL(payload, { margin: 1, errorCorrectionLevel: "M", width: 512 });
}
