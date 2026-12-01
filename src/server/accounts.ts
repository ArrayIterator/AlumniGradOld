/** Creation and credential checks for the two separate identity tables (`users`, `members`). */
import type { Settings } from "../shared/settings";
import { hashPassword, needsRehash, validatePassword, verifyPassword } from "./auth/password";
import type { SessionScope } from "./auth/sessions";
import { type Db, newId, toDbTime } from "./db";
import { RPC_ERRORS, RpcError } from "./rpc/core";

/** Account statuses shared by both identity tables. */
export const ACCOUNT_STATUSES = ["active", "pending", "suspended", "banned", "archived", "trash"] as const;

/** Account status. */
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** Input for a new internal user. */
export interface NewUser {
  email: string;
  username: string;
  displayName: string;
  password: string;
  status: AccountStatus;
  roles: string[];
}

const assertPassword = (password: string) => {
  const problem = validatePassword(password);
  if (problem) {
    throw new RpcError(RPC_ERRORS.invalidParams, problem, { field: "password" });
  }
};

/**
 * Creates a user and assigns roles by slug.
 * @throws `conflict` when email/username is taken, `invalidParams` for unknown roles or weak passwords.
 */
export async function createUser(db: Db, input: NewUser, settings: Settings): Promise<string> {
  assertPassword(input.password);
  const taken =
    await db.sql`SELECT id FROM users WHERE email = ${input.email} OR username = ${input.username}`;
  if (taken.length) {
    throw new RpcError(RPC_ERRORS.conflict, "Email or username already in use");
  }
  const roles: { id: string; slug: string }[] = input.roles.length
    ? await db.sql`SELECT id, slug FROM roles WHERE slug IN ${db.sql(input.roles)}`
    : [];
  if (roles.length !== new Set(input.roles).size || roles.some((r) => !input.roles.includes(r.slug))) {
    throw new RpcError(RPC_ERRORS.invalidParams, "Unknown role", { field: "roles" });
  }
  const id = newId();
  const hash = await hashPassword(input.password, settings);
  await db.sql.begin(async (tx) => {
    await tx`INSERT INTO users (id, email, username, display_name, password_hash, status)
             VALUES (${id}, ${input.email}, ${input.username}, ${input.displayName}, ${hash}, ${input.status})`;
    for (const role of roles) {
      await tx`INSERT INTO user_roles (user_id, role_id) VALUES (${id}, ${role.id})`;
    }
  });
  return id;
}

/** Input for a new external member. */
export interface NewMember {
  email: string;
  displayName: string;
  organization: string | null;
  password: string;
  status: AccountStatus;
}

/**
 * Creates an external member (never an alumni user).
 * @throws `conflict` when the email is taken.
 */
export async function createMember(db: Db, input: NewMember, settings: Settings): Promise<string> {
  assertPassword(input.password);
  const taken = await db.sql`SELECT id FROM members WHERE email = ${input.email}`;
  if (taken.length) {
    throw new RpcError(RPC_ERRORS.conflict, "Email already registered");
  }
  const id = newId();
  const hash = await hashPassword(input.password, settings);
  await db.sql`INSERT INTO members (id, email, display_name, organization, password_hash, status)
               VALUES (${id}, ${input.email}, ${input.displayName}, ${input.organization}, ${hash}, ${input.status})`;
  return id;
}

/**
 * Verifies credentials within one identity table and upgrades outdated hashes.
 * @param login - email (both scopes) or username (users only).
 * @returns the owner id when the password matches and the account is active, otherwise `null`.
 */
export async function checkCredentials(
  db: Db,
  scope: SessionScope,
  login: string,
  password: string,
  settings: Settings,
): Promise<string | null> {
  const rows: { id: string; password_hash: string | null; status: string }[] =
    scope === "users"
      ? await db.sql`SELECT id, password_hash, status FROM users WHERE email = ${login} OR username = ${login}`
      : await db.sql`SELECT id, password_hash, status FROM members WHERE email = ${login}`;
  const row = rows[0];
  const ok = await verifyPassword(password, row?.password_hash ?? null);
  if (!row || !ok || row.status !== "active") {
    return null;
  }
  if (row.password_hash && needsRehash(row.password_hash, settings)) {
    const hash = await hashPassword(password, settings);
    const now = toDbTime(new Date());
    if (scope === "users") {
      await db.sql`UPDATE users SET password_hash = ${hash}, updated_at = ${now} WHERE id = ${row.id}`;
    } else {
      await db.sql`UPDATE members SET password_hash = ${hash}, updated_at = ${now} WHERE id = ${row.id}`;
    }
  }
  return row.id;
}
