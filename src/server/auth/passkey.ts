/**
 * WebAuthn passkeys (SKILL §4) and passkey account recovery.
 *
 * Registration and authentication use stateless signed challenges: the challenge the
 * browser signs is `HMAC-SHA256(APP_SECRET, scope + owner + challenge + exp)`, so no
 * challenge table is needed and a challenge cannot be replayed for another account or
 * after expiry (10 minutes). Only ES256 (P-256) credentials are accepted; the public
 * key is stored as JWK in `passkeys.public_key` and the signature is verified with
 * `dsaEncoding: "ieee-p1363"` (raw R‖S, as WebAuthn produces).
 *
 * Attestation statements are not verified (`fmt: "none"` and `"packed"` are accepted
 * after the `authData` integrity checks) — the server trusts the authenticator's
 * key material, not its attestation certificate chain. A sign-count that does not
 * increase is treated as a cloned authenticator and the authentication is rejected.
 */
import {
  createHash,
  createPublicKey,
  verify as cryptoVerify,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { Db } from "../db";
import { toDbTime } from "../db";
import { hmacHex, randomToken } from "./crypto";
import type { SessionScope } from "./sessions";

/** Challenge lifetime (10 minutes). */
export const PASSKEY_CHALLENGE_TTL_MS = 10 * 60 * 1000;
/** Relying-party name shown by the authenticator. */
export const RP_NAME = "AlumniGrad";

/** A signed challenge handed to the browser. */
export interface PasskeyChallenge {
  challenge: string;
  /** HMAC-bound wrapper the browser returns; proves the challenge was issued for this owner. */
  token: string;
  expiresAt: string;
}

/** Creates a challenge bound to one owner and scope. */
export function createPasskeyChallenge(
  secret: string,
  scope: SessionScope,
  ownerId: string,
): PasskeyChallenge {
  const challenge = randomToken();
  const expiresAt = new Date(Date.now() + PASSKEY_CHALLENGE_TTL_MS);
  const token = hmacHex(secret, `${scope}:${ownerId}:${challenge}:${expiresAt.getTime()}`);
  return { challenge, token, expiresAt: expiresAt.toISOString() };
}

/** Verifies a challenge token for one owner and scope (also checks expiry). */
export function verifyPasskeyChallenge(
  secret: string,
  scope: SessionScope,
  ownerId: string,
  challenge: string,
  token: string,
  expiresAt: string,
): boolean {
  if (Number.isNaN(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now()) return false;
  const expected = hmacHex(secret, `${scope}:${ownerId}:${challenge}:${Date.parse(expiresAt)}`);
  return (
    Buffer.from(expected).length === Buffer.from(token).length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(token))
  );
}

/** Minimal CBOR value. */
export type CborValue =
  | number
  | string
  | Uint8Array
  | boolean
  | null
  | CborValue[]
  | Map<CborValue, CborValue>;

/** Decodes CBOR (major types 0–7, definite lengths only). */
export function decodeCbor(bytes: Uint8Array): CborValue {
  let pos = 0;
  const readHeader = (): { major: number; value: number } => {
    const b = bytes[pos++] as number;
    const major = b >> 5;
    let value = b & 0x1f;
    if (value < 24) return { major, value };
    if (value === 24) value = bytes[pos++] as number;
    else if (value === 25) {
      value = ((bytes[pos] as number) << 8) | (bytes[pos + 1] as number);
      pos += 2;
    } else if (value === 26) {
      value =
        ((bytes[pos] as number) << 24) |
        ((bytes[pos + 1] as number) << 16) |
        ((bytes[pos + 2] as number) << 8) |
        (bytes[pos + 3] as number);
      pos += 4;
    } else throw new Error("Unsupported CBOR length encoding.");
    return { major, value };
  };
  const read = (): CborValue => {
    const { major, value } = readHeader();
    if (major === 0) return value;
    if (major === 1) return -1 - value;
    if (major === 2) {
      const out = bytes.slice(pos, pos + value);
      pos += value;
      return out;
    }
    if (major === 3) {
      const out = new TextDecoder().decode(bytes.slice(pos, pos + value));
      pos += value;
      return out;
    }
    if (major === 4) {
      const out: CborValue[] = [];
      for (let i = 0; i < value; i += 1) out.push(read());
      return out;
    }
    if (major === 5) {
      const out = new Map<CborValue, CborValue>();
      for (let i = 0; i < value; i += 1) out.set(read(), read());
      return out;
    }
    if (major === 7) {
      if (value === 20) return false;
      if (value === 21) return true;
      if (value === 22) return null;
      throw new Error(`Unsupported CBOR simple value ${value}.`);
    }
    throw new Error(`Unsupported CBOR major type ${major}.`);
  };
  return read();
}

/** Encodes a value as CBOR (used to build attestation objects in tests). */
export function encodeCbor(value: CborValue): Uint8Array {
  const parts: Uint8Array[] = [];
  const header = (major: number, n: number): void => {
    if (n < 24) parts.push(new Uint8Array([major * 32 + n]));
    else if (n < 256) parts.push(new Uint8Array([major * 32 + 24, n]));
    else if (n < 65536) parts.push(new Uint8Array([major * 32 + 25, (n >> 8) & 0xff, n & 0xff]));
    else
      parts.push(
        new Uint8Array([major * 32 + 26, (n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]),
      );
  };
  const encode = (v: CborValue): void => {
    if (typeof v === "number") {
      if (Number.isInteger(v) && v >= 0) header(0, v);
      else if (Number.isInteger(v)) header(1, -1 - v);
      else throw new Error("CBOR encoder only supports integers.");
    } else if (typeof v === "string") {
      const bytes = new TextEncoder().encode(v);
      header(3, bytes.length);
      parts.push(bytes);
    } else if (v instanceof Uint8Array) {
      header(2, v.length);
      parts.push(v);
    } else if (Array.isArray(v)) {
      header(4, v.length);
      for (const item of v) encode(item);
    } else if (v instanceof Map) {
      header(5, v.size);
      for (const [k, val] of v) {
        encode(k);
        encode(val);
      }
    } else if (typeof v === "boolean") header(7, v ? 21 : 20);
    else if (v === null) header(7, 22);
    else throw new Error("Unsupported CBOR value.");
  };
  encode(value);
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

const b64url = (value: string): Uint8Array =>
  Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
const toB64url = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Parsed `authenticatorData` (fixed 37-byte prefix plus attested credential data). */
export interface ParsedAuthData {
  rpIdHash: Uint8Array;
  flags: number;
  signCount: number;
  credentialId: Uint8Array | null;
  coseKey: Map<CborValue, CborValue> | null;
}

function parseAuthData(authData: Uint8Array): ParsedAuthData {
  if (authData.length < 37) throw new Error("authenticatorData is too short.");
  const rpIdHash = authData.slice(0, 32);
  const flags = authData[32] as number;
  const signCount =
    ((authData[33] as number) << 24) |
    ((authData[34] as number) << 16) |
    ((authData[35] as number) << 8) |
    (authData[36] as number);
  if ((flags & 0x40) === 0) return { rpIdHash, flags, signCount, credentialId: null, coseKey: null };
  let pos = 37;
  pos += 16; // AAGUID
  const credIdLen = ((authData[pos] as number) << 8) | (authData[pos + 1] as number);
  pos += 2;
  const credentialId = authData.slice(pos, pos + credIdLen);
  pos += credIdLen;
  const coseKey = decodeCbor(authData.slice(pos)) as Map<CborValue, CborValue>;
  return { rpIdHash, flags, signCount, credentialId, coseKey };
}

function cosePublicKeyJwk(coseKey: Map<CborValue, CborValue>): { x: string; y: string } {
  const get = (k: number): Uint8Array => {
    const v = coseKey.get(k);
    if (!(v instanceof Uint8Array)) throw new Error("COSE public key is missing a coordinate.");
    return v;
  };
  if (coseKey.get(1) !== 2 || coseKey.get(3) !== -7 || coseKey.get(-1) !== 1)
    throw new Error("Only ES256 (P-256) credentials are supported.");
  return { x: toB64url(get(-2)), y: toB64url(get(-3)) };
}

function checkClientData(
  raw: string,
  expectedType: "webauthn.create" | "webauthn.get",
  challenge: string,
  origin: string,
): void {
  const clientData = JSON.parse(new TextDecoder().decode(b64url(raw))) as {
    type?: string;
    challenge?: string;
    origin?: string;
  };
  if (clientData.type !== expectedType) throw new Error("clientData type mismatch.");
  if (clientData.challenge !== challenge) throw new Error("clientData challenge mismatch.");
  if (clientData.origin !== origin) throw new Error("clientData origin mismatch.");
}

function checkRpIdHash(rpIdHash: Uint8Array, rpId: string): void {
  const expected = createHash("sha256").update(rpId, "utf8").digest();
  if (rpIdHash.length !== 32 || !timingSafeEqual(Buffer.from(rpIdHash), expected))
    throw new Error("rpIdHash mismatch.");
}

/** Registration response as sent by the browser. */
export interface RegistrationResponse {
  credentialId: string;
  clientDataJSON: string;
  attestationObject: string;
  transports?: string[];
}

/**
 * Verifies a registration ceremony and stores the credential.
 * @returns the stored credential id.
 * @throws when the challenge, origin, `authData` or key is invalid.
 */
export async function verifyRegistration(
  db: Db,
  secret: string,
  scope: SessionScope,
  ownerId: string,
  challenge: PasskeyChallenge,
  response: RegistrationResponse,
  origin: string,
  rpId: string,
  label?: string,
): Promise<string> {
  if (
    !verifyPasskeyChallenge(secret, scope, ownerId, challenge.challenge, challenge.token, challenge.expiresAt)
  )
    throw new Error("Invalid or expired challenge.");
  checkClientData(response.clientDataJSON, "webauthn.create", challenge.challenge, origin);
  const attestation = decodeCbor(b64url(response.attestationObject)) as Map<CborValue, CborValue>;
  const fmt = attestation.get("fmt");
  if (fmt !== "none" && fmt !== "packed") throw new Error(`Unsupported attestation format: ${String(fmt)}.`);
  const authDataRaw = attestation.get("authData");
  if (!(authDataRaw instanceof Uint8Array)) throw new Error("Attestation is missing authData.");
  const parsed = parseAuthData(authDataRaw);
  checkRpIdHash(parsed.rpIdHash, rpId);
  if ((parsed.flags & 0x01) === 0) throw new Error("User presence flag is not set.");
  if (!parsed.credentialId || !parsed.coseKey) throw new Error("Attested credential data is missing.");
  const jwk = cosePublicKeyJwk(parsed.coseKey);
  const credentialId = toB64url(parsed.credentialId);
  const publicKey = JSON.stringify({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y });
  const now = toDbTime(new Date());
  const userId = scope === "users" ? ownerId : null;
  const memberId = scope === "members" ? ownerId : null;
  await db.sql`INSERT INTO passkeys (id, user_id, member_id, credential_id, public_key, sign_count,
      transports, label, created_at)
    VALUES (${randomUUID()}, ${userId}, ${memberId}, ${credentialId}, ${publicKey}, 0,
      ${response.transports?.join(",") ?? null}, ${label ?? null}, ${now})`;
  return credentialId;
}

/** Authentication response as sent by the browser. */
export interface AuthenticationResponse {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

/**
 * Verifies an authentication ceremony.
 * @returns the owner id when the signature, challenge, origin and sign count all check out.
 * @throws when anything is invalid (including a non-increasing sign count, i.e. a clone).
 */
export async function verifyAuthentication(
  db: Db,
  secret: string,
  scope: SessionScope,
  ownerId: string,
  challenge: PasskeyChallenge,
  response: AuthenticationResponse,
  origin: string,
  rpId: string,
): Promise<string> {
  if (
    !verifyPasskeyChallenge(secret, scope, ownerId, challenge.challenge, challenge.token, challenge.expiresAt)
  )
    throw new Error("Invalid or expired challenge.");
  checkClientData(response.clientDataJSON, "webauthn.get", challenge.challenge, origin);
  const rows: {
    id: string;
    public_key: string;
    sign_count: number;
    user_id: string | null;
    member_id: string | null;
  }[] =
    scope === "users"
      ? await db.sql`SELECT id, public_key, sign_count, user_id, member_id FROM passkeys
          WHERE credential_id = ${response.credentialId} AND user_id = ${ownerId}`
      : await db.sql`SELECT id, public_key, sign_count, user_id, member_id FROM passkeys
          WHERE credential_id = ${response.credentialId} AND member_id = ${ownerId}`;
  const row = rows[0];
  if (!row) throw new Error("Unknown credential.");
  const authData = b64url(response.authenticatorData);
  const parsed = parseAuthData(authData);
  checkRpIdHash(parsed.rpIdHash, rpId);
  if ((parsed.flags & 0x01) === 0) throw new Error("User presence flag is not set.");
  if (row.sign_count > 0 && parsed.signCount <= Number(row.sign_count))
    throw new Error("Sign count did not increase: possible cloned authenticator.");
  const jwk = JSON.parse(row.public_key) as { x: string; y: string };
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, format: "jwk" });
  const clientDataHash = createHash("sha256").update(b64url(response.clientDataJSON)).digest();
  const signed = Buffer.concat([Buffer.from(authData), clientDataHash]);
  const ok = cryptoVerify(null, signed, { key, dsaEncoding: "ieee-p1363" }, b64url(response.signature));
  if (!ok) throw new Error("Assertion signature is invalid.");
  await db.sql`UPDATE passkeys SET sign_count = ${parsed.signCount}, last_used_at = CURRENT_TIMESTAMP
    WHERE id = ${row.id}`;
  return ownerId;
}

/** Lists a user's passkeys (credential id, label, last use — never the public key). */
export async function listPasskeys(
  db: Db,
  scope: SessionScope,
  ownerId: string,
): Promise<{ id: string; credentialId: string; label: string | null; lastUsedAt: string | null }[]> {
  const rows: Record<string, unknown>[] =
    scope === "users"
      ? await db.sql`SELECT id, credential_id, label, last_used_at FROM passkeys WHERE user_id = ${ownerId} ORDER BY created_at DESC`
      : await db.sql`SELECT id, credential_id, label, last_used_at FROM passkeys WHERE member_id = ${ownerId} ORDER BY created_at DESC`;
  return rows.map((r) => ({
    id: String(r.id),
    credentialId: String(r.credential_id),
    label: (r.label as string | null) ?? null,
    lastUsedAt: (r.last_used_at as string | null) ?? null,
  }));
}

/** Deletes one passkey of an owner. */
export async function deletePasskey(db: Db, scope: SessionScope, ownerId: string, id: string): Promise<void> {
  if (scope === "users") await db.sql`DELETE FROM passkeys WHERE id = ${id} AND user_id = ${ownerId}`;
  else await db.sql`DELETE FROM passkeys WHERE id = ${id} AND member_id = ${ownerId}`;
}
