/**
 * Built-in OAuth 2.0 authorization server (SKILL §4).
 *
 * Grants: Authorization Code + PKCE (S256 and plain) for browser clients, and Client
 * Credentials for machine clients. Authorization codes, access tokens and refresh
 * tokens are stored only as SHA-256 hashes in `oauth_tokens`; codes are single-use
 * (deleted on exchange) and expire after 10 minutes, access tokens after 1 hour.
 * Consent is required unless the client is marked trusted (`oauth_clients.is_trusted`)
 * — the consent screen itself is a structured UI (name, logo, scopes, branding
 * fields only; free-form HTML is never rendered from a client record).
 *
 * Social connectors (Google / LinkedIn / GitHub / Microsoft) are handled as
 * `auth_identities` rows created after the provider's own OAuth flow; this module
 * only issues AlumniGrad's own tokens.
 */
import type { Db } from "../db";
import { toDbTime } from "../db";
import { randomToken, sha256Hex } from "./crypto";
import { hashPassword, verifyPassword } from "./password";
import type { SessionScope } from "./sessions";

/** Authorization code lifetime (10 minutes) and access-token lifetime (1 hour). */
export const OAUTH_TTL = {
  codeMs: 10 * 60 * 1000,
  accessMs: 60 * 60 * 1000,
  refreshMs: 30 * 24 * 60 * 60 * 1000,
} as const;
/** Grants the server issues. */
export const OAUTH_GRANTS = ["authorization_code", "client_credentials", "refresh_token"] as const;
/** Scopes the server recognises (clients may only request a subset of their registered scopes). */
export const OAUTH_SCOPES = ["read", "write", "profile", "media", "events", "mcp"] as const;

/** An OAuth client row. */
export interface OAuthClient {
  id: string;
  name: string;
  clientType: "public" | "confidential";
  redirectUris: string[];
  grantTypes: string[];
  scopes: string[];
  isTrusted: boolean;
}

/** Loads a client by id. */
export async function getOAuthClient(db: Db, clientId: string): Promise<OAuthClient | null> {
  const rows: Record<string, unknown>[] = await db.sql`
    SELECT id, name, client_type, redirect_uris, grant_types, scopes, is_trusted
    FROM oauth_clients WHERE id = ${clientId}`;
  const r = rows[0];
  if (!r) {
    return null;
  }
  return {
    id: String(r.id),
    name: String(r.name),
    clientType: r.client_type as "public" | "confidential",
    redirectUris: JSON.parse(String(r.redirect_uris)) as string[],
    grantTypes: String(r.grant_types)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    scopes: String(r.scopes)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    isTrusted: Number(r.is_trusted) === 1,
  };
}

/**
 * Registers a client. Confidential clients get a secret (returned once, stored as an
 * Argon2id hash); public clients (PKCE) get none.
 * @returns the client id and, for confidential clients, the raw secret to show once.
 */
export async function registerOAuthClient(
  db: Db,
  input: {
    id: string;
    name: string;
    clientType: "public" | "confidential";
    redirectUris: string[];
    grantTypes: string[];
    scopes: string[];
    isTrusted: boolean;
    argonMemoryKib: number;
  },
): Promise<{ id: string; secret: string | null }> {
  const secret = input.clientType === "confidential" ? randomToken() : null;
  const secretHash = secret ? await hashPassword(secret, { argonMemoryKib: input.argonMemoryKib }) : null;
  await db.sql`INSERT INTO oauth_clients (id, name, client_type, secret_hash, redirect_uris, grant_types, scopes, is_trusted)
    VALUES (${input.id}, ${input.name}, ${input.clientType}, ${secretHash},
      ${JSON.stringify(input.redirectUris)}, ${input.grantTypes.join(",")}, ${input.scopes.join(",")},
      ${input.isTrusted ? 1 : 0})`;
  return { id: input.id, secret };
}

/** Verifies a confidential client's secret (public clients have none to check). */
export async function verifyClientSecret(db: Db, clientId: string, secret: string): Promise<boolean> {
  const rows: { secret_hash: string | null; client_type: string }[] = await db.sql`
    SELECT secret_hash, client_type FROM oauth_clients WHERE id = ${clientId}`;
  const row = rows[0];
  if (row?.client_type !== "confidential") {
    return false;
  }
  return verifyPassword(secret, row.secret_hash);
}

/** Checks that every requested scope is registered for the client. */
export function scopesAllowed(client: OAuthClient, requested: string[]): boolean {
  return requested.every(
    (s) => OAUTH_SCOPES.includes(s as (typeof OAUTH_SCOPES)[number]) && client.scopes.includes(s),
  );
}

/** PKCE code-challenge verification (S256 or plain). */
export function verifyPkce(method: string, challenge: string, verifier: string): boolean {
  if (method === "plain") {
    return verifier === challenge;
  }
  if (method !== "S256") {
    return false;
  }
  const digest = new Bun.CryptoHasher("sha256").update(verifier).digest("base64");
  return digest.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") === challenge;
}

/** Authorization-code issuance (after the resource owner authenticated and consented). */
export interface AuthorizationCode {
  code: string;
  clientId: string;
  scope: SessionScope;
  ownerId: string;
  scopes: string[];
  expiresAt: Date;
}

/**
 * Issues an authorization code.
 * @throws when the redirect URI is not registered for the client or the scopes are not allowed.
 */
export async function issueAuthorizationCode(
  db: Db,
  client: OAuthClient,
  input: {
    scope: SessionScope;
    ownerId: string;
    redirectUri: string;
    scopes: string[];
    codeChallenge: string | null;
    codeChallengeMethod: string | null;
  },
): Promise<AuthorizationCode> {
  if (!client.redirectUris.includes(input.redirectUri)) {
    throw new Error("redirect_uri is not registered for this client.");
  }
  if (!scopesAllowed(client, input.scopes)) {
    throw new Error("Requested scopes are not allowed.");
  }
  const code = randomToken();
  const expiresAt = new Date(Date.now() + OAUTH_TTL.codeMs);
  const userId = input.scope === "users" ? input.ownerId : null;
  const memberId = input.scope === "members" ? input.ownerId : null;
  await db.sql`INSERT INTO oauth_tokens (token_hash, token_kind, client_id, user_id, member_id, scopes,
      code_challenge, expires_at)
    VALUES (${sha256Hex(code)}, 'auth_code', ${client.id}, ${userId}, ${memberId},
      ${input.scopes.join(",")}, ${input.codeChallengeMethod ? `${input.codeChallengeMethod}:${input.codeChallenge ?? ""}` : null},
      ${toDbTime(expiresAt)})`;
  return {
    code,
    clientId: client.id,
    scope: input.scope,
    ownerId: input.ownerId,
    scopes: input.scopes,
    expiresAt,
  };
}

/** An issued token pair. */
export interface TokenPair {
  accessToken: string;
  refreshToken: string | null;
  tokenType: "Bearer";
  expiresIn: number;
  scopes: string[];
}

async function storeToken(
  db: Db,
  kind: "access" | "refresh",
  clientId: string,
  scope: SessionScope,
  ownerId: string | null,
  scopes: string[],
  ttlMs: number,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + ttlMs);
  const userId = scope === "users" ? ownerId : null;
  const memberId = scope === "members" ? ownerId : null;
  await db.sql`INSERT INTO oauth_tokens (token_hash, token_kind, client_id, user_id, member_id, scopes, expires_at)
    VALUES (${sha256Hex(token)}, ${kind}, ${clientId}, ${userId}, ${memberId}, ${scopes.join(",")}, ${toDbTime(expiresAt)})`;
  return { token, expiresAt };
}

/**
 * Exchanges an authorization code for tokens (PKCE verified, code deleted on use).
 * @returns the token pair, or `null` when the code is unknown, expired or already used.
 */
export async function exchangeAuthorizationCode(
  db: Db,
  clientId: string,
  code: string,
  codeVerifier: string | null,
  redirectUri: string,
): Promise<TokenPair | null> {
  const client = await getOAuthClient(db, clientId);
  if (!client?.redirectUris.includes(redirectUri)) {
    return null;
  }
  const now = toDbTime(new Date());
  const rows: {
    user_id: string | null;
    member_id: string | null;
    scopes: string;
    code_challenge: string | null;
  }[] = await db.sql`SELECT user_id, member_id, scopes, code_challenge FROM oauth_tokens
      WHERE token_hash = ${sha256Hex(code)} AND token_kind = 'auth_code' AND client_id = ${clientId}
      AND revoked_at IS NULL AND expires_at > ${now}`;
  const row = rows[0];
  if (!row) {
    return null;
  }
  if (row.code_challenge) {
    const [method = "S256", challenge = ""] = row.code_challenge.split(":");
    if (!codeVerifier || !verifyPkce(method, challenge, codeVerifier)) {
      return null;
    }
  }
  const scope: SessionScope = row.user_id !== null ? "users" : "members";
  const ownerId = (row.user_id ?? row.member_id) as string;
  const scopes = row.scopes.split(",").filter(Boolean);
  await db.sql`DELETE FROM oauth_tokens WHERE token_hash = ${sha256Hex(code)} AND token_kind = 'auth_code'`;
  const access = await storeToken(db, "access", clientId, scope, ownerId, scopes, OAUTH_TTL.accessMs);
  const refresh = await storeToken(db, "refresh", clientId, scope, ownerId, scopes, OAUTH_TTL.refreshMs);
  return {
    accessToken: access.token,
    refreshToken: refresh.token,
    tokenType: "Bearer",
    expiresIn: OAUTH_TTL.accessMs / 1000,
    scopes,
  };
}

/**
 * Client Credentials grant: a confidential client authenticates with its secret and
 * receives an access token with no resource owner attached.
 */
export async function clientCredentialsToken(
  db: Db,
  clientId: string,
  secret: string,
  requestedScopes: string[],
): Promise<TokenPair | null> {
  const client = await getOAuthClient(db, clientId);
  if (client?.clientType !== "confidential") {
    return null;
  }
  if (!client.grantTypes.includes("client_credentials")) {
    return null;
  }
  if (!(await verifyClientSecret(db, clientId, secret))) {
    return null;
  }
  if (!scopesAllowed(client, requestedScopes)) {
    return null;
  }
  const access = await storeToken(db, "access", clientId, "users", null, requestedScopes, OAUTH_TTL.accessMs);
  return {
    accessToken: access.token,
    refreshToken: null,
    tokenType: "Bearer",
    expiresIn: OAUTH_TTL.accessMs / 1000,
    scopes: requestedScopes,
  };
}

/** A validated access token. */
export interface AccessTokenInfo {
  clientId: string;
  scope: SessionScope | null;
  ownerId: string | null;
  scopes: string[];
  expiresAt: string | null;
}

/**
 * Refresh-token grant: a valid refresh token is rotated (deleted, then a fresh pair
 * is issued) so a stolen refresh token can only be used once.
 * @returns the new token pair, or `null` when the token is unknown or expired.
 */
export async function exchangeRefreshToken(
  db: Db,
  clientId: string,
  refreshToken: string,
): Promise<TokenPair | null> {
  const now = toDbTime(new Date());
  const rows: { user_id: string | null; member_id: string | null; scopes: string }[] =
    await db.sql`SELECT user_id, member_id, scopes FROM oauth_tokens
      WHERE token_hash = ${sha256Hex(refreshToken)} AND token_kind = 'refresh' AND client_id = ${clientId}
      AND revoked_at IS NULL AND expires_at > ${now}`;
  const row = rows[0];
  if (!row) {
    return null;
  }
  const scope: SessionScope = row.user_id !== null ? "users" : "members";
  const ownerId = (row.user_id ?? row.member_id) as string;
  const scopes = row.scopes.split(",").filter(Boolean);
  await db.sql`DELETE FROM oauth_tokens WHERE token_hash = ${sha256Hex(refreshToken)} AND token_kind = 'refresh'`;
  const access = await storeToken(db, "access", clientId, scope, ownerId, scopes, OAUTH_TTL.accessMs);
  const refresh = await storeToken(db, "refresh", clientId, scope, ownerId, scopes, OAUTH_TTL.refreshMs);
  return {
    accessToken: access.token,
    refreshToken: refresh.token,
    tokenType: "Bearer",
    expiresIn: OAUTH_TTL.accessMs / 1000,
    scopes,
  };
}

/** Validates a Bearer access token (introspection). */
export async function introspectAccessToken(db: Db, token: string): Promise<AccessTokenInfo | null> {
  const now = toDbTime(new Date());
  const rows: {
    client_id: string;
    user_id: string | null;
    member_id: string | null;
    scopes: string;
    expires_at: unknown;
  }[] = await db.sql`SELECT client_id, user_id, member_id, scopes, expires_at FROM oauth_tokens
      WHERE token_hash = ${sha256Hex(token)} AND token_kind = 'access' AND revoked_at IS NULL AND expires_at > ${now}`;
  const row = rows[0];
  if (!row) {
    return null;
  }
  const scope: SessionScope | null =
    row.user_id !== null ? "users" : row.member_id !== null ? "members" : null;
  return {
    clientId: row.client_id,
    scope,
    ownerId: row.user_id ?? row.member_id,
    scopes: row.scopes.split(",").filter(Boolean),
    expiresAt: row.expires_at ? new Date(`${String(row.expires_at).replace(" ", "T")}Z`).toISOString() : null,
  };
}

/** Revokes a token by its raw value (any kind). */
export async function revokeToken(db: Db, token: string): Promise<boolean> {
  const updated = await db.sql`UPDATE oauth_tokens SET revoked_at = CURRENT_TIMESTAMP
    WHERE token_hash = ${sha256Hex(token)} AND revoked_at IS NULL`;
  return updated.count > 0;
}

/** Deletes expired and revoked OAuth tokens. */
export async function purgeOAuthTokens(db: Db): Promise<number> {
  const result = await db.sql`DELETE FROM oauth_tokens
    WHERE revoked_at IS NOT NULL OR expires_at <= ${toDbTime(new Date())}`;
  return result.count;
}
