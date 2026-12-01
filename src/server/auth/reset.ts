/**
 * Expiring, single-use password-reset tokens (`password_resets`).
 *
 * Only the SHA-256 of a token is ever stored; the raw token is emailed once and then
 * forgotten. A token is valid for 1 hour, can be used exactly once (`used_at` is set
 * atomically), and consuming it revokes every active session of the owner — a reset
 * never leaves a possibly-compromised session alive.
 */

import type { Settings } from "../../shared/settings";
import { type Db, toDbTime } from "../db";
import { randomToken, sha256Hex } from "./crypto";
import { hashPassword, validatePassword } from "./password";
import { revokeAllSessions, type SessionScope } from "./sessions";

/** Reset token lifetime (1 hour). */
export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

/** A reset request: the raw token to email plus its owner. */
export interface ResetRequest {
  token: string;
  scope: SessionScope;
  ownerId: string;
  expiresAt: Date;
}

/**
 * Creates a reset token for an account looked up by email. The caller decides what
 * to do when the email is unknown — the usual choice is to pretend success so the
 * endpoint does not reveal whether an account exists.
 * @returns the token to email, or `null` when no active account has that email.
 */
export async function requestPasswordReset(
  db: Db,
  scope: SessionScope,
  email: string,
): Promise<ResetRequest | null> {
  const emailLower = email.toLowerCase();
  const rows: { id: string; status: string }[] =
    scope === "users"
      ? await db.sql`SELECT id, status FROM users WHERE email = ${emailLower}`
      : await db.sql`SELECT id, status FROM members WHERE email = ${emailLower}`;
  const row = rows[0];
  if (row?.status !== "active") {
    return null;
  }
  const token = randomToken();
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);
  const userId = scope === "users" ? row.id : null;
  const memberId = scope === "members" ? row.id : null;
  await db.sql`INSERT INTO password_resets (token_hash, user_id, member_id, expires_at)
    VALUES (${sha256Hex(token)}, ${userId}, ${memberId}, ${toDbTime(expiresAt)})`;
  return { token, scope, ownerId: row.id, expiresAt };
}

/**
 * Consumes a reset token and sets a new password.
 * @returns `true` when the token was valid and the password was changed.
 */
export async function consumePasswordReset(
  db: Db,
  token: string,
  newPassword: string,
  settings: Settings,
): Promise<boolean> {
  const problem = validatePassword(newPassword);
  if (problem) {
    throw new Error(problem);
  }
  const hash = sha256Hex(token);
  const now = toDbTime(new Date());
  const rows: { user_id: string | null; member_id: string | null; expires_at: unknown }[] =
    await db.sql`SELECT user_id, member_id, expires_at FROM password_resets
      WHERE token_hash = ${hash} AND used_at IS NULL AND expires_at > ${now}`;
  const row = rows[0];
  if (!row) {
    return false;
  }
  const scope: SessionScope = row.user_id !== null ? "users" : "members";
  const ownerId = (row.user_id ?? row.member_id) as string;
  const passwordHash = await hashPassword(newPassword, settings);
  const used = await db.sql`UPDATE password_resets SET used_at = ${now}
    WHERE token_hash = ${hash} AND used_at IS NULL`;
  if (used.count === 0) {
    return false;
  }
  if (scope === "users") {
    await db.sql`UPDATE users SET password_hash = ${passwordHash}, updated_at = ${now} WHERE id = ${ownerId}`;
  } else {
    await db.sql`UPDATE members SET password_hash = ${passwordHash}, updated_at = ${now} WHERE id = ${ownerId}`;
  }
  await revokeAllSessions(db, scope, ownerId);
  return true;
}

/** Deletes expired or already-used reset tokens. */
export async function purgeResetTokens(db: Db): Promise<number> {
  const result = await db.sql`DELETE FROM password_resets
    WHERE used_at IS NOT NULL OR expires_at <= ${toDbTime(new Date())}`;
  return result.count;
}
