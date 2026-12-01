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
 * Attestation verification (W3C WebAuthn Level 2, §8) — the attestation statement
 * is verified, not just the `authData` integrity checks:
 * - Supported formats: `"none"`, `"packed"` (self-attestation and `x5c`), `"fido-u2f"`.
 * - `"packed"` self-attestation: `sig` over `authData ‖ SHA-256(clientDataJSON)`
 *   verified with the credential public key; `alg` must be ES256 (-7).
 * - `"packed"` with `x5c`: the certificate chain is verified end to end — every
 *   certificate within its validity period, every signature verified by its issuer,
 *   the root self-signed and a CA, the leaf not a CA — and `sig` verified with the
 *   leaf public key (`alg` -7 ES256 or -257 RS256).
 * - `"fido-u2f"`: one leaf certificate (valid, not a CA) and `sig` verified over
 *   `0x00 ‖ rpIdHash ‖ clientDataHash ‖ credentialId ‖ 0x04 ‖ x ‖ y` (DER ECDSA).
 * - Rejected: `"android-key"`, `"tpm"`, `"apple"`, `"android-safetynet"` and any
 *   other format. Those need platform trust anchors (Google/Apple attestation
 *   roots, TPM endorsement certificates, a FIDO Metadata Service) that this
 *   server does not bundle; rejecting them is safer than accepting them
 *   unverified. Most platform authenticators (passkey providers) send `"none"`,
 *   and security keys send `"packed"` or `"fido-u2f"`, so the supported set
 *   covers the authenticators in real use.
 * - Trust-anchor caveat: there is no FIDO Metadata Service integration, so a
 *   verified `"packed"`/`"fido-u2f"` chain proves the attestation came from a
 *   certificate in the presented chain — not that the authenticator model is in
 *   a trusted metadata set. The attestation format and AAGUID are stored on the
 *   credential (`passkeys.attestation_fmt`, `passkeys.aaguid`) for audit.
 * A sign-count that does not increase is treated as a cloned authenticator and
 * the authentication is rejected.
 */

import type { KeyObject } from "node:crypto";
import {
  createHash,
  createPublicKey,
  constants as cryptoConstants,
  verify as cryptoVerify,
  randomUUID,
  timingSafeEqual,
  X509Certificate,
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
  if (Number.isNaN(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now()) {
    return false;
  }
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
    if (value < 24) {
      return { major, value };
    }
    if (value === 24) {
      value = bytes[pos++] as number;
    } else if (value === 25) {
      value = ((bytes[pos] as number) << 8) | (bytes[pos + 1] as number);
      pos += 2;
    } else if (value === 26) {
      value =
        ((bytes[pos] as number) << 24) |
        ((bytes[pos + 1] as number) << 16) |
        ((bytes[pos + 2] as number) << 8) |
        (bytes[pos + 3] as number);
      pos += 4;
    } else {
      throw new Error("Unsupported CBOR length encoding.");
    }
    return { major, value };
  };
  const read = (): CborValue => {
    const { major, value } = readHeader();
    if (major === 0) {
      return value;
    }
    if (major === 1) {
      return -1 - value;
    }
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
      for (let i = 0; i < value; i += 1) {
        out.push(read());
      }
      return out;
    }
    if (major === 5) {
      const out = new Map<CborValue, CborValue>();
      for (let i = 0; i < value; i += 1) {
        out.set(read(), read());
      }
      return out;
    }
    if (major === 7) {
      if (value === 20) {
        return false;
      }
      if (value === 21) {
        return true;
      }
      if (value === 22) {
        return null;
      }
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
    if (n < 24) {
      parts.push(new Uint8Array([major * 32 + n]));
    } else if (n < 256) {
      parts.push(new Uint8Array([major * 32 + 24, n]));
    } else if (n < 65536) {
      parts.push(new Uint8Array([major * 32 + 25, (n >> 8) & 0xff, n & 0xff]));
    } else {
      parts.push(
        new Uint8Array([major * 32 + 26, (n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]),
      );
    }
  };
  const encode = (v: CborValue): void => {
    if (typeof v === "number") {
      if (Number.isInteger(v) && v >= 0) {
        header(0, v);
      } else if (Number.isInteger(v)) {
        header(1, -1 - v);
      } else {
        throw new Error("CBOR encoder only supports integers.");
      }
    } else if (typeof v === "string") {
      const bytes = new TextEncoder().encode(v);
      header(3, bytes.length);
      parts.push(bytes);
    } else if (v instanceof Uint8Array) {
      header(2, v.length);
      parts.push(v);
    } else if (Array.isArray(v)) {
      header(4, v.length);
      for (const item of v) {
        encode(item);
      }
    } else if (v instanceof Map) {
      header(5, v.size);
      for (const [k, val] of v) {
        encode(k);
        encode(val);
      }
    } else if (typeof v === "boolean") {
      header(7, v ? 21 : 20);
    } else if (v === null) {
      header(7, 22);
    } else {
      throw new Error("Unsupported CBOR value.");
    }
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
  /** 16-byte AAGUID, present only when the attested-credential-data flag is set. */
  aaguid: Uint8Array | null;
  credentialId: Uint8Array | null;
  coseKey: Map<CborValue, CborValue> | null;
}

function parseAuthData(authData: Uint8Array): ParsedAuthData {
  if (authData.length < 37) {
    throw new Error("authenticatorData is too short.");
  }
  const rpIdHash = authData.slice(0, 32);
  const flags = authData[32] as number;
  const signCount =
    ((authData[33] as number) << 24) |
    ((authData[34] as number) << 16) |
    ((authData[35] as number) << 8) |
    (authData[36] as number);
  if ((flags & 0x40) === 0) {
    return { rpIdHash, flags, signCount, aaguid: null, credentialId: null, coseKey: null };
  }
  let pos = 37;
  const aaguid = authData.slice(pos, pos + 16);
  pos += 16; // AAGUID
  const credIdLen = ((authData[pos] as number) << 8) | (authData[pos + 1] as number);
  pos += 2;
  const credentialId = authData.slice(pos, pos + credIdLen);
  pos += credIdLen;
  const coseKey = decodeCbor(authData.slice(pos)) as Map<CborValue, CborValue>;
  return { rpIdHash, flags, signCount, aaguid, credentialId, coseKey };
}

/** Formats a 16-byte AAGUID as a canonical UUID string. */
export function aaguidToUuid(aaguid: Uint8Array): string {
  const hex = Buffer.from(aaguid).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function cosePublicKeyJwk(coseKey: Map<CborValue, CborValue>): { x: string; y: string } {
  const get = (k: number): Uint8Array => {
    const v = coseKey.get(k);
    if (!(v instanceof Uint8Array)) {
      throw new Error("COSE public key is missing a coordinate.");
    }
    return v;
  };
  if (coseKey.get(1) !== 2 || coseKey.get(3) !== -7 || coseKey.get(-1) !== 1) {
    throw new Error("Only ES256 (P-256) credentials are supported.");
  }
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
  if (clientData.type !== expectedType) {
    throw new Error("clientData type mismatch.");
  }
  if (clientData.challenge !== challenge) {
    throw new Error("clientData challenge mismatch.");
  }
  if (clientData.origin !== origin) {
    throw new Error("clientData origin mismatch.");
  }
}

function checkRpIdHash(rpIdHash: Uint8Array, rpId: string): void {
  const expected = createHash("sha256").update(rpId, "utf8").digest();
  if (rpIdHash.length !== 32 || !timingSafeEqual(Buffer.from(rpIdHash), expected)) {
    throw new Error("rpIdHash mismatch.");
  }
}

/** Attestation formats the server verifies (W3C WebAuthn Level 2, §8). */
export const SUPPORTED_ATTESTATION_FORMATS = ["none", "packed", "fido-u2f"] as const;
/** One of the verified attestation formats. */
export type AttestationFormat = (typeof SUPPORTED_ATTESTATION_FORMATS)[number];

function requireBytes(value: CborValue | undefined, what: string): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new Error(`Attestation is missing ${what}.`);
  }
  return value;
}

/** Rejects a certificate that is expired or not yet valid. */
function checkCertificateValidity(cert: X509Certificate): void {
  const now = Date.now();
  const from = Date.parse(cert.validFrom);
  const to = Date.parse(cert.validTo);
  if (Number.isNaN(from) || Number.isNaN(to) || now < from || now > to) {
    throw new Error("Attestation certificate is expired or not yet valid.");
  }
}

/**
 * Verifies an attestation certificate chain, leaf first.
 * Every certificate must be within its validity period, every signature must
 * verify with its issuer's public key, and the root must be self-signed and a CA.
 * @throws when the chain is broken, expired, or not rooted in a self-signed CA.
 */
function verifyCertificateChain(chain: X509Certificate[]): void {
  for (const cert of chain) {
    checkCertificateValidity(cert);
  }
  for (let i = 0; i < chain.length - 1; i += 1) {
    const cert = chain[i] as X509Certificate;
    const issuer = chain[i + 1] as X509Certificate;
    if (cert.issuer !== issuer.subject) {
      throw new Error("Attestation certificate chain is broken: issuer mismatch.");
    }
    if (!cert.verify(issuer.publicKey)) {
      throw new Error("Attestation certificate chain signature is invalid.");
    }
  }
  const root = chain[chain.length - 1] as X509Certificate;
  if (root.issuer !== root.subject || !root.verify(root.publicKey)) {
    throw new Error("Attestation certificate chain root is not self-signed.");
  }
  if (!root.ca) {
    throw new Error("Attestation certificate chain root is not a CA.");
  }
}

/** Parses one DER certificate from an `x5c` entry. */
function parseAttestationCertificate(der: CborValue, format: string): X509Certificate {
  if (!(der instanceof Uint8Array)) {
    throw new Error(`${format} attestation certificate is not valid DER.`);
  }
  try {
    return new X509Certificate(der);
  } catch {
    throw new Error(`${format} attestation certificate is not valid DER.`);
  }
}

/**
 * Verifies an attestation signature over `authData ‖ clientDataHash`.
 * ES256 (-7) uses raw R‖S; RS256 (-257) uses PKCS #1 v1.5 with SHA-256.
 * @throws when the algorithm is unsupported or the signature does not verify.
 */
function verifyAttestationSignature(
  alg: number,
  key: KeyObject,
  signed: Uint8Array,
  signature: Uint8Array,
): void {
  let ok: boolean;
  if (alg === -7) {
    ok = cryptoVerify(null, signed, { key, dsaEncoding: "ieee-p1363" }, signature);
  } else if (alg === -257) {
    ok = cryptoVerify("sha256", signed, { key, padding: cryptoConstants.RSA_PKCS1_PADDING }, signature);
  } else {
    throw new Error(`Unsupported attestation signature algorithm: ${alg}.`);
  }
  if (!ok) {
    throw new Error("Attestation signature is invalid.");
  }
}

/**
 * Verifies a registration attestation statement (W3C WebAuthn Level 2, §8).
 * @param fmt the attestation format from the attestation object.
 * @param attStmt the attestation statement (CBOR map).
 * @param authData the raw authenticator data.
 * @param clientDataHash SHA-256 of the raw `clientDataJSON`.
 * @param parsed the parsed authenticator data.
 * @returns the verified attestation format.
 * @throws when the format is unsupported, the statement is malformed, a
 * certificate chain does not verify, or a signature does not verify.
 */
export function verifyAttestation(
  fmt: string,
  attStmt: Map<CborValue, CborValue>,
  authData: Uint8Array,
  clientDataHash: Uint8Array,
  parsed: ParsedAuthData,
): AttestationFormat {
  const signed = Buffer.concat([Buffer.from(authData), Buffer.from(clientDataHash)]);
  if (fmt === "none") {
    if (attStmt.size !== 0) {
      throw new Error('Attestation format "none" must have an empty attestation statement.');
    }
    return "none";
  }
  if (fmt === "packed") {
    const alg = attStmt.get("alg");
    if (typeof alg !== "number") {
      throw new Error("Packed attestation is missing alg.");
    }
    const sig = requireBytes(attStmt.get("sig"), "packed attestation signature");
    const x5c = attStmt.get("x5c");
    if (x5c === undefined) {
      // Self-attestation: signed with the credential public key itself.
      if (alg !== -7) {
        throw new Error("Packed self-attestation only supports ES256 (alg -7).");
      }
      if (!parsed.coseKey) {
        throw new Error("Attested credential data is missing.");
      }
      const jwk = cosePublicKeyJwk(parsed.coseKey);
      const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, format: "jwk" });
      verifyAttestationSignature(alg, key, signed, sig);
      return "packed";
    }
    if (!Array.isArray(x5c) || x5c.length === 0) {
      throw new Error("Packed attestation x5c is empty.");
    }
    if (alg !== -7 && alg !== -257) {
      throw new Error(`Unsupported packed attestation algorithm: ${alg}.`);
    }
    const chain = x5c.map((der) => parseAttestationCertificate(der, "Packed"));
    verifyCertificateChain(chain);
    const leaf = chain[0] as X509Certificate;
    if (leaf.ca) {
      throw new Error("Packed attestation leaf certificate must not be a CA.");
    }
    verifyAttestationSignature(alg, leaf.publicKey, signed, sig);
    return "packed";
  }
  if (fmt === "fido-u2f") {
    const sig = requireBytes(attStmt.get("sig"), "FIDO U2F attestation signature");
    const x5c = attStmt.get("x5c");
    if (!Array.isArray(x5c) || x5c.length !== 1) {
      throw new Error("FIDO U2F attestation must carry exactly one certificate.");
    }
    const leaf = parseAttestationCertificate(x5c[0] as CborValue, "FIDO U2F");
    checkCertificateValidity(leaf);
    if (leaf.ca) {
      throw new Error("FIDO U2F attestation certificate must not be a CA.");
    }
    if (!parsed.coseKey || !parsed.credentialId) {
      throw new Error("Attested credential data is missing.");
    }
    const jwk = cosePublicKeyJwk(parsed.coseKey);
    const x = Buffer.from(jwk.x.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    const y = Buffer.from(jwk.y.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    const verificationData = Buffer.concat([
      Buffer.from([0x00]),
      Buffer.from(parsed.rpIdHash),
      Buffer.from(clientDataHash),
      Buffer.from(parsed.credentialId),
      Buffer.concat([Buffer.from([0x04]), x, y]),
    ]);
    // FIDO U2F signatures are DER-encoded ECDSA (not raw R‖S).
    if (!cryptoVerify(null, verificationData, leaf.publicKey, sig)) {
      throw new Error("FIDO U2F attestation signature is invalid.");
    }
    return "fido-u2f";
  }
  throw new Error(`Unsupported attestation format: ${fmt}.`);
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
 * The attestation statement is verified (see {@link verifyAttestation}); the
 * attestation format and AAGUID are stored on the credential for audit.
 * @returns the stored credential id.
 * @throws when the challenge, origin, `authData`, attestation or key is invalid.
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
  ) {
    throw new Error("Invalid or expired challenge.");
  }
  checkClientData(response.clientDataJSON, "webauthn.create", challenge.challenge, origin);
  const attestation = decodeCbor(b64url(response.attestationObject));
  if (!(attestation instanceof Map)) {
    throw new Error("Attestation object is not a CBOR map.");
  }
  const fmt = attestation.get("fmt");
  if (typeof fmt !== "string") {
    throw new Error("Attestation is missing fmt.");
  }
  const attStmt = attestation.get("attStmt");
  if (!(attStmt instanceof Map)) {
    throw new Error("Attestation is missing attStmt.");
  }
  const authDataRaw = attestation.get("authData");
  if (!(authDataRaw instanceof Uint8Array)) {
    throw new Error("Attestation is missing authData.");
  }
  const parsed = parseAuthData(authDataRaw);
  checkRpIdHash(parsed.rpIdHash, rpId);
  if ((parsed.flags & 0x01) === 0) {
    throw new Error("User presence flag is not set.");
  }
  if ((parsed.flags & 0x40) === 0) {
    throw new Error("Attested credential data flag is not set.");
  }
  if (!parsed.credentialId || !parsed.coseKey) {
    throw new Error("Attested credential data is missing.");
  }
  const clientDataHash = createHash("sha256").update(b64url(response.clientDataJSON)).digest();
  const attestationFormat = verifyAttestation(fmt, attStmt, authDataRaw, clientDataHash, parsed);
  const jwk = cosePublicKeyJwk(parsed.coseKey);
  const credentialId = toB64url(parsed.credentialId);
  const publicKey = JSON.stringify({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y });
  const now = toDbTime(new Date());
  const userId = scope === "users" ? ownerId : null;
  const memberId = scope === "members" ? ownerId : null;
  await db.sql`INSERT INTO passkeys (id, user_id, member_id, credential_id, public_key, sign_count,
      transports, label, aaguid, attestation_fmt, created_at)
    VALUES (${randomUUID()}, ${userId}, ${memberId}, ${credentialId}, ${publicKey}, 0,
      ${response.transports?.join(",") ?? null}, ${label ?? null},
      ${parsed.aaguid ? aaguidToUuid(parsed.aaguid) : null}, ${attestationFormat}, ${now})`;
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
  ) {
    throw new Error("Invalid or expired challenge.");
  }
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
  if (!row) {
    throw new Error("Unknown credential.");
  }
  const authData = b64url(response.authenticatorData);
  const parsed = parseAuthData(authData);
  checkRpIdHash(parsed.rpIdHash, rpId);
  if ((parsed.flags & 0x01) === 0) {
    throw new Error("User presence flag is not set.");
  }
  if (row.sign_count > 0 && parsed.signCount <= Number(row.sign_count)) {
    throw new Error("Sign count did not increase: possible cloned authenticator.");
  }
  const jwk = JSON.parse(row.public_key) as { x: string; y: string };
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, format: "jwk" });
  const clientDataHash = createHash("sha256").update(b64url(response.clientDataJSON)).digest();
  const signed = Buffer.concat([Buffer.from(authData), clientDataHash]);
  const ok = cryptoVerify(null, signed, { key, dsaEncoding: "ieee-p1363" }, b64url(response.signature));
  if (!ok) {
    throw new Error("Assertion signature is invalid.");
  }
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
  if (scope === "users") {
    await db.sql`DELETE FROM passkeys WHERE id = ${id} AND user_id = ${ownerId}`;
  } else {
    await db.sql`DELETE FROM passkeys WHERE id = ${id} AND member_id = ${ownerId}`;
  }
}
