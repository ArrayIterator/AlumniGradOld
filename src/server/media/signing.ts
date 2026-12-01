/**
 * HMAC-signed, expiring keys for private attachments (`/attachments/priv/…?key=…`).
 *
 * A key is `<exp>.<signature>` where `exp` is a Unix timestamp and the signature is
 * `HMAC-SHA256(APP_SECRET, "<media_id>.<exp>")`. Keys are stateless — no database row
 * is needed to verify them — and they stop working the moment `exp` passes or
 * `APP_SECRET` rotates.
 */
import { hmacHex, safeEqualHex } from "../auth/crypto";

/** Default lifetime of a signed attachment key (5 minutes). */
export const SIGNED_KEY_TTL_SECONDS = 300;

/**
 * Signs a private media id.
 * @param expiresAtSeconds - Unix timestamp when the key stops working.
 * @returns the `?key=` value.
 */
export function signAttachmentKey(secret: string, mediaId: string, expiresAtSeconds: number): string {
  const exp = String(Math.floor(expiresAtSeconds));
  return `${exp}.${hmacHex(secret, `${mediaId}.${exp}`)}`;
}

/** Signs a media id for the default TTL starting now. */
export function signAttachmentKeyFor(
  secret: string,
  mediaId: string,
  ttlSeconds: number = SIGNED_KEY_TTL_SECONDS,
): string {
  return signAttachmentKey(secret, mediaId, Math.floor(Date.now() / 1000) + ttlSeconds);
}

/**
 * Verifies a signed key for a media id.
 * @returns `true` only when the signature matches and the key has not expired.
 */
export function verifyAttachmentKey(
  secret: string,
  mediaId: string,
  key: string | null | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!key) {
    return false;
  }
  const dot = key.indexOf(".");
  if (dot <= 0) {
    return false;
  }
  const exp = Number(key.slice(0, dot));
  if (!Number.isInteger(exp) || exp <= nowSeconds) {
    return false;
  }
  return safeEqualHex(hmacHex(secret, `${mediaId}.${exp}`), key.slice(dot + 1));
}
