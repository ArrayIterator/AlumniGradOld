/**
 * TOTP multi-factor authentication for internal `users` (SKILL §4).
 *
 * The TOTP secret is stored AES-256-GCM encrypted (`mfa_totp.secret_encrypted`) and
 * backup codes are stored as SHA-256 hashes (`mfa_totp.recovery_codes_hash`, JSON
 * array) — a database leak never yields a usable second factor. Verification accepts
 * the current 30-second step plus one step either side (clock skew), and a used backup
 * code is consumed immediately. MFA is enforced at login: a session whose
 * `sessions.mfa_passed` is `0` is created only after the second factor succeeds.
 */
import { Secret, TOTP } from "otpauth";
import type { Db } from "../db";
import { decryptSecret, encryptSecret, randomToken, sha256Hex } from "./crypto";

/** TOTP step and code length (RFC 6238 defaults). */
export const TOTP_CONFIG = { periodSeconds: 30, digits: 6, window: 1 } as const;
/** How many single-use backup codes are issued at enrolment. */
export const BACKUP_CODE_COUNT = 8;

/** A TOTP enrolment: the secret to show as a QR code, and the backup codes to print once. */
export interface TotpEnrolment {
  secret: string;
  otpauthUrl: string;
  backupCodes: string[];
}

/** Generates a fresh TOTP secret, otpauth URL and backup codes (shown once, never stored raw). */
export function generateTotpEnrolment(issuer: string, accountName: string): TotpEnrolment {
  const secret = new Secret({ size: 20 });
  const totp = new TOTP({
    issuer,
    label: accountName,
    algorithm: "SHA1",
    digits: TOTP_CONFIG.digits,
    period: TOTP_CONFIG.periodSeconds,
    secret,
  });
  const backupCodes = Array.from({ length: BACKUP_CODE_COUNT }, () =>
    randomToken().slice(0, 8).toUpperCase(),
  );
  return { secret: secret.base32, otpauthUrl: totp.toString(), backupCodes };
}

function totpFor(secretBase32: string): TOTP {
  return new TOTP({
    algorithm: "SHA1",
    digits: TOTP_CONFIG.digits,
    period: TOTP_CONFIG.periodSeconds,
    secret: Secret.fromBase32(secretBase32),
  });
}

/**
 * Verifies a 6-digit TOTP code against a base32 secret, allowing one step of clock skew.
 * @returns `true` when the code matches the current, previous or next step.
 */
export function verifyTotpCode(secretBase32: string, code: string, nowMs = Date.now()): boolean {
  if (!/^\d{6}$/.test(code)) {
    return false;
  }
  const totp = totpFor(secretBase32);
  const step = Math.floor(nowMs / 1000 / TOTP_CONFIG.periodSeconds);
  for (let delta = -TOTP_CONFIG.window; delta <= TOTP_CONFIG.window; delta += 1) {
    if (totp.generate({ timestamp: (step + delta) * TOTP_CONFIG.periodSeconds * 1000 }) === code) {
      return true;
    }
  }
  return false;
}

/** Generates the current TOTP code (used by tests and the enrolment confirmation step). */
export function currentTotpCode(secretBase32: string, nowMs = Date.now()): string {
  return totpFor(secretBase32).generate({ timestamp: nowMs });
}

/**
 * Enrols (or re-enrols) a user in TOTP. The secret is encrypted before storage and
 * the backup codes are stored hashed; the caller must show the raw codes once.
 * @returns the enrolment the caller shows to the user (secret, QR URL, backup codes).
 */
export async function enrolTotp(
  db: Db,
  appSecret: string,
  userId: string,
  issuer: string,
  accountName: string,
): Promise<TotpEnrolment> {
  const enrolment = generateTotpEnrolment(issuer, accountName);
  const hashes = enrolment.backupCodes.map((c) => sha256Hex(c));
  const encrypted = encryptSecret(appSecret, enrolment.secret);
  const updated = await db.sql`UPDATE mfa_totp SET secret_encrypted = ${encrypted},
    recovery_codes_hash = ${JSON.stringify(hashes)}, confirmed_at = NULL WHERE user_id = ${userId}`;
  if (updated.count === 0) {
    await db.sql`INSERT INTO mfa_totp (user_id, secret_encrypted, recovery_codes_hash)
      VALUES (${userId}, ${encrypted}, ${JSON.stringify(hashes)})`;
  }
  return enrolment;
}

/** Marks a user's TOTP enrolment confirmed (after they prove a code works). */
export async function confirmTotp(db: Db, userId: string): Promise<void> {
  await db.sql`UPDATE mfa_totp SET confirmed_at = CURRENT_TIMESTAMP WHERE user_id = ${userId}`;
}

/** True when the user has a confirmed TOTP enrolment. */
export async function hasConfirmedTotp(db: Db, userId: string): Promise<boolean> {
  const rows: { confirmed_at: unknown }[] = await db.sql`
    SELECT confirmed_at FROM mfa_totp WHERE user_id = ${userId}`;
  return rows[0]?.confirmed_at !== null && rows[0]?.confirmed_at !== undefined;
}

/**
 * Verifies a second-factor attempt for a user: a TOTP code first, then a backup code.
 * A successful backup code is consumed (removed from the stored hash list).
 * @returns `true` when the factor is valid.
 */
export async function verifySecondFactor(
  db: Db,
  appSecret: string,
  userId: string,
  code: string,
): Promise<boolean> {
  const rows: { secret_encrypted: string; recovery_codes_hash: string }[] = await db.sql`
    SELECT secret_encrypted, recovery_codes_hash FROM mfa_totp WHERE user_id = ${userId}`;
  const row = rows[0];
  if (!row) {
    return false;
  }
  const secret = decryptSecret(appSecret, row.secret_encrypted);
  if (verifyTotpCode(secret, code)) {
    return true;
  }
  const hashes = JSON.parse(row.recovery_codes_hash) as string[];
  const hash = sha256Hex(code);
  const index = hashes.indexOf(hash);
  if (index === -1) {
    return false;
  }
  hashes.splice(index, 1);
  await db.sql`UPDATE mfa_totp SET recovery_codes_hash = ${JSON.stringify(hashes)} WHERE user_id = ${userId}`;
  return true;
}

/** Disables TOTP for a user. */
export async function disableTotp(db: Db, userId: string): Promise<void> {
  await db.sql`DELETE FROM mfa_totp WHERE user_id = ${userId}`;
}
