/**
 * Server-side sessions with strict identity scoping. A `users` session can never authenticate a
 * `members` request and vice versa: each scope has its own cookie, and every lookup filters on
 * `scope` as well as the token hash. Only the SHA-256 of the bearer token is stored.
 */
import { type Db, fromDbTime, toDbTime } from "../db";

/** Identity table a session belongs to. */
export type SessionScope = "users" | "members";

/** Cookie name per scope. */
export const SESSION_COOKIE: Record<SessionScope, string> = { users: "ag_user", members: "ag_member" };

/** Session lifetime. */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** A validated session joined with its active owner. */
export interface Session {
  id: string;
  scope: SessionScope;
  ownerId: string;
  csrfToken: string;
  expiresAt: string;
}

const sha256 = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
const randomToken = (bytes: number) =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");

/** Metadata recorded with a new session. */
export interface SessionMeta {
  ip: string | null;
  userAgent: string | null;
}

/**
 * Creates a session for an owner in the given scope.
 * @returns the bearer token (cookie value) and the session record.
 */
export async function createSession(
  db: Db,
  scope: SessionScope,
  ownerId: string,
  meta: SessionMeta,
): Promise<{ token: string; session: Session }> {
  const token = randomToken(32);
  const id = sha256(token);
  const csrfToken = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
  const expires = new Date(Date.now() + SESSION_TTL_MS);
  const userId = scope === "users" ? ownerId : null;
  const memberId = scope === "members" ? ownerId : null;
  const ua = meta.userAgent?.slice(0, 255) ?? null;
  await db.sql`
    INSERT INTO sessions (id, scope, user_id, member_id, csrf_secret, ip, user_agent, expires_at)
    VALUES (${id}, ${scope}, ${userId}, ${memberId}, ${csrfToken}, ${meta.ip}, ${ua}, ${toDbTime(expires)})`;
  return { token, session: { id, scope, ownerId, csrfToken, expiresAt: expires.toISOString() } };
}

/**
 * Resolves a bearer token within one scope. Expired sessions and sessions whose owner is no
 * longer `active` are rejected.
 * @returns the session, or `null`.
 */
export async function findSession(
  db: Db,
  scope: SessionScope,
  token: string | undefined,
): Promise<Session | null> {
  if (!token || token.length > 128) {
    return null;
  }
  const id = sha256(token);
  const now = toDbTime(new Date());
  const rows: { id: string; owner_id: string; csrf_secret: string; expires_at: unknown }[] =
    scope === "users"
      ? await db.sql`
          SELECT s.id, s.user_id AS owner_id, s.csrf_secret, s.expires_at FROM sessions s
          JOIN users u ON u.id = s.user_id
          WHERE s.id = ${id} AND s.scope = 'users' AND s.expires_at > ${now} AND u.status = 'active'`
      : await db.sql`
          SELECT s.id, s.member_id AS owner_id, s.csrf_secret, s.expires_at FROM sessions s
          JOIN members m ON m.id = s.member_id
          WHERE s.id = ${id} AND s.scope = 'members' AND s.expires_at > ${now} AND m.status = 'active'`;
  const row = rows[0];
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    scope,
    ownerId: row.owner_id,
    csrfToken: row.csrf_secret.trim(),
    expiresAt: fromDbTime(row.expires_at) ?? "",
  };
}

/** Deletes one session. */
export async function revokeSession(db: Db, id: string): Promise<void> {
  await db.sql`DELETE FROM sessions WHERE id = ${id}`;
}

/** Deletes every session of an owner (used after password resets and suspensions). */
export async function revokeAllSessions(db: Db, scope: SessionScope, ownerId: string): Promise<void> {
  if (scope === "users") {
    await db.sql`DELETE FROM sessions WHERE scope = 'users' AND user_id = ${ownerId}`;
  } else {
    await db.sql`DELETE FROM sessions WHERE scope = 'members' AND member_id = ${ownerId}`;
  }
}

/** Deletes expired sessions; returns how many were removed. */
export async function purgeExpiredSessions(db: Db): Promise<number> {
  const result = await db.sql`DELETE FROM sessions WHERE expires_at <= ${toDbTime(new Date())}`;
  return result.count;
}

/** Constant-time string comparison for CSRF tokens. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
