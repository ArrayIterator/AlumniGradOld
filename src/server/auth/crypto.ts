/**
 * Symmetric helpers for secrets stored in the database (`*_encrypted` columns) and for
 * HMAC-signed tokens (signed attachment URLs, ticket QR codes, OAuth codes).
 *
 * Encryption is AES-256-GCM with a key derived from `APP_SECRET` via SHA-256; every
 * ciphertext carries its own random IV and authentication tag, so identical plaintexts
 * never produce identical ciphertexts. The key derivation is deterministic per secret,
 * so values survive restarts as long as `APP_SECRET` does not change — rotating
 * `APP_SECRET` invalidates previously encrypted values by design.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Derives the 32-byte AES key for one application secret. */
function aesKey(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

/**
 * Encrypts plaintext with AES-256-GCM.
 * @returns base64 `iv || tag || ciphertext`.
 */
export function encryptSecret(secret: string, plaintext: string): string {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = createCipheriv("aes-256-gcm", aesKey(secret), iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from(iv), cipher.getAuthTag(), body]).toString("base64");
}

/**
 * Decrypts a value produced by {@link encryptSecret}.
 * @throws when the value is malformed or the tag does not verify (wrong secret / tampered).
 */
export function decryptSecret(secret: string, value: string): string {
  const raw = Buffer.from(value, "base64");
  if (raw.length < 28) {
    throw new Error("Encrypted value is too short");
  }
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const body = raw.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", aesKey(secret), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}

/**
 * HMAC-SHA256 of `message` under `secret`, hex-encoded.
 * @param secret - application secret (never logged or returned to clients).
 */
export function hmacHex(secret: string, message: string): string {
  return createHmac("sha256", secret).update(message, "utf8").digest("hex");
}

/** SHA-256 of `value`, hex-encoded (used to store bearer/reset tokens by hash only). */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Random URL-safe token (32 bytes → 43 chars). */
export function randomToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

/** Constant-time comparison for hex digests of equal length. */
export function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}
