/**
 * WebAuthn attestation verification (Task 6): `fmt: "none"`, `"packed"`
 * (self-attestation and `x5c` chains, ES256 and RS256) and `"fido-u2f"` are
 * verified; platform formats that need trust anchors this server does not
 * bundle (`"android-key"`, `"tpm"`, …) are rejected.
 *
 * Certificates are real X.509 fixtures generated with openssl and committed
 * under `tests/fixtures/passkey/` (a root CA, a leaf it signed, a leaf signed
 * by a different root, an expired leaf, a CA-flagged leaf, and an RSA root +
 * leaf) — no live authenticator is needed. The `auth.mfa.*` RPC methods are
 * unchanged, so the existing registration round-trip in `auth-mcp.test.ts`
 * still covers the `fmt: "none"` happy path end to end.
 */

import { describe, expect, test } from "bun:test";
import {
  createHash,
  createPrivateKey,
  constants as cryptoConstants,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createUser } from "../../src/server/accounts";
import {
  aaguidToUuid,
  type CborValue,
  createPasskeyChallenge,
  encodeCbor,
  verifyRegistration,
} from "../../src/server/auth/passkey";
import { openDatabase } from "../../src/server/db";
import { migrate } from "../../src/server/db/migrate";
import { DEFAULT_SETTINGS } from "../../src/shared/settings";
import { freshDb } from "./helpers";

const SECRET = "test-app-secret-that-is-long-enough-1234";
const PASSWORD = "correct horse battery";
const ORIGIN = "https://alumni.owlgraduation.example";
const RP_ID = "alumni.owlgraduation.example";
/** Fixed AAGUID used by every fixture credential (bytes 01..10). */
const AAGUID = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

const FIXTURES = join(import.meta.dir, "../fixtures/passkey");
const der = (name: string): Uint8Array => new Uint8Array(readFileSync(join(FIXTURES, `${name}.der`)));
const attestationKey = (name: string) => createPrivateKey(readFileSync(join(FIXTURES, `${name}-key.pem`)));

const toB64url = (b: Uint8Array): string =>
  Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string): Buffer => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
const b64decodeJwk = (s: string): Buffer => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

async function makeUser(db: Awaited<ReturnType<typeof freshDb>>, email: string): Promise<string> {
  return createUser(
    db,
    {
      email,
      username: email.split("@")[0] as string,
      displayName: email,
      password: PASSWORD,
      status: "active",
      roles: [],
    },
    DEFAULT_SETTINGS,
  );
}

/** One fresh P-256 credential with its authenticator data. */
function newCredential() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const x = b64decodeJwk(jwk.x as string);
  const y = b64decodeJwk(jwk.y as string);
  const credentialId = randomBytes(16);
  const coseKey = new Map<CborValue, CborValue>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, new Uint8Array(x)],
    [-3, new Uint8Array(y)],
  ]);
  const authData = Buffer.concat([
    createHash("sha256").update(RP_ID).digest(),
    Buffer.from([0x41, 0, 0, 0, 0]),
    Buffer.from(AAGUID),
    Buffer.from([0, 16]),
    credentialId,
    Buffer.from(encodeCbor(coseKey)),
  ]);
  return { publicKey, privateKey, jwk, x, y, credentialId, coseKey, authData: new Uint8Array(authData) };
}

type Credential = ReturnType<typeof newCredential>;
type Db = Awaited<ReturnType<typeof freshDb>>;

/**
 * Runs one registration attempt, building the attestation statement from the
 * challenge-bound client-data hash so signatures are always over the real
 * `authData ‖ clientDataHash`.
 */
async function registerWith(
  db: Db,
  userId: string,
  cred: Credential,
  fmt: string,
  makeAttStmt: (authData: Uint8Array, clientDataHash: Uint8Array) => Map<CborValue, CborValue>,
  opts: { origin?: string; authData?: Uint8Array } = {},
): Promise<string> {
  const challenge = createPasskeyChallenge(SECRET, "users", userId);
  const clientDataJSON = toB64url(
    new TextEncoder().encode(
      JSON.stringify({
        type: "webauthn.create",
        challenge: challenge.challenge,
        origin: opts.origin ?? ORIGIN,
      }),
    ),
  );
  const clientDataHash = createHash("sha256").update(fromB64url(clientDataJSON)).digest();
  const authData = opts.authData ?? cred.authData;
  const attStmt = makeAttStmt(authData, new Uint8Array(clientDataHash));
  const attestation = encodeCbor(
    new Map<CborValue, CborValue>([
      ["fmt", fmt],
      ["attStmt", attStmt],
      ["authData", authData],
    ]),
  );
  return verifyRegistration(
    db,
    SECRET,
    "users",
    userId,
    challenge,
    {
      credentialId: toB64url(new Uint8Array(cred.credentialId)),
      clientDataJSON,
      attestationObject: toB64url(attestation),
      transports: ["usb"],
    },
    ORIGIN,
    RP_ID,
    "Test key",
  );
}

/** Signs `authData ‖ clientDataHash` the way a packed attestation does. */
function packedSignature(
  alg: number,
  key: ReturnType<typeof attestationKey>,
  authData: Uint8Array,
  clientDataHash: Uint8Array,
): Uint8Array {
  const signed = Buffer.concat([Buffer.from(authData), Buffer.from(clientDataHash)]);
  if (alg === -7) return new Uint8Array(sign(null, signed, { key, dsaEncoding: "ieee-p1363" }));
  return new Uint8Array(sign("sha256", signed, { key, padding: cryptoConstants.RSA_PKCS1_PADDING }));
}

/** Signs the FIDO U2F verification data (DER-encoded ECDSA). */
function u2fSignature(
  key: ReturnType<typeof attestationKey>,
  rpIdHash: Uint8Array,
  clientDataHash: Uint8Array,
  cred: Credential,
): Uint8Array {
  const signed = Buffer.concat([
    Buffer.from([0x00]),
    Buffer.from(rpIdHash),
    Buffer.from(clientDataHash),
    Buffer.from(cred.credentialId),
    Buffer.concat([Buffer.from([0x04]), cred.x, cred.y]),
  ]);
  return new Uint8Array(sign(null, signed, key));
}

async function storedPasskey(
  db: Db,
  credentialId: string,
): Promise<{ aaguid: string | null; attestation_fmt: string | null } | undefined> {
  const rows: { aaguid: string | null; attestation_fmt: string | null }[] =
    await db.sql`SELECT aaguid, attestation_fmt FROM passkeys WHERE credential_id = ${credentialId}`;
  return rows[0];
}

describe("passkey attestation verification", () => {
  test("migration 0004 applies and adds the provenance columns", async () => {
    const db = await openDatabase(":memory:");
    try {
      expect(await migrate(db)).toEqual(["0001", "0002", "0003", "0004"]);
      const cols: { name: string }[] = await db.sql`PRAGMA table_info(passkeys)`;
      const names = cols.map((c) => c.name);
      expect(names).toContain("aaguid");
      expect(names).toContain("attestation_fmt");
    } finally {
      await db.close();
    }
  });

  test("packed self-attestation registers and stores format + AAGUID", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "self@owlgraduation.example");
      const cred = newCredential();
      const storedId = await registerWith(
        db,
        userId,
        cred,
        "packed",
        (authData, clientDataHash) =>
          new Map<CborValue, CborValue>([
            ["alg", -7],
            ["sig", packedSignature(-7, cred.privateKey, authData, clientDataHash)],
          ]),
      );
      expect(storedId).toBe(toB64url(new Uint8Array(cred.credentialId)));
      const row = await storedPasskey(db, storedId);
      expect(row?.attestation_fmt).toBe("packed");
      expect(row?.aaguid).toBe(aaguidToUuid(AAGUID));
    } finally {
      await db.close();
    }
  });

  test("packed self-attestation rejects a tampered signature", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "self-tamper@owlgraduation.example");
      const cred = newCredential();
      await expect(
        registerWith(db, userId, cred, "packed", (authData, clientDataHash) => {
          const sig = packedSignature(-7, cred.privateKey, authData, clientDataHash);
          sig[10] = (sig[10] as number) ^ 0xff;
          return new Map<CborValue, CborValue>([
            ["alg", -7],
            ["sig", sig],
          ]);
        }),
      ).rejects.toThrow("Attestation signature is invalid.");
    } finally {
      await db.close();
    }
  });

  test("packed self-attestation rejects a non-ES256 alg", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "self-alg@owlgraduation.example");
      const cred = newCredential();
      await expect(
        registerWith(
          db,
          userId,
          cred,
          "packed",
          (authData, clientDataHash) =>
            new Map<CborValue, CborValue>([
              ["alg", -257],
              ["sig", packedSignature(-7, cred.privateKey, authData, clientDataHash)],
            ]),
        ),
      ).rejects.toThrow("Packed self-attestation only supports ES256");
    } finally {
      await db.close();
    }
  });

  test("packed x5c with a valid chain registers", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "x5c@owlgraduation.example");
      const cred = newCredential();
      const storedId = await registerWith(
        db,
        userId,
        cred,
        "packed",
        (authData, clientDataHash) =>
          new Map<CborValue, CborValue>([
            ["alg", -7],
            ["sig", packedSignature(-7, attestationKey("leaf"), authData, clientDataHash)],
            ["x5c", [der("leaf"), der("root")]],
          ]),
      );
      const row = await storedPasskey(db, storedId);
      expect(row?.attestation_fmt).toBe("packed");
    } finally {
      await db.close();
    }
  });

  test("packed x5c rejects a chain rooted at the wrong CA", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "x5c-wrong@owlgraduation.example");
      const cred = newCredential();
      await expect(
        registerWith(
          db,
          userId,
          cred,
          "packed",
          (authData, clientDataHash) =>
            new Map<CborValue, CborValue>([
              ["alg", -7],
              ["sig", packedSignature(-7, attestationKey("leaf"), authData, clientDataHash)],
              ["x5c", [der("leaf"), der("other-root")]],
            ]),
        ),
      ).rejects.toThrow("issuer mismatch");
    } finally {
      await db.close();
    }
  });

  test("packed x5c rejects a leaf signed by an unpresented root", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "x5c-unpresented@owlgraduation.example");
      const cred = newCredential();
      await expect(
        registerWith(
          db,
          userId,
          cred,
          "packed",
          (authData, clientDataHash) =>
            new Map<CborValue, CborValue>([
              ["alg", -7],
              ["sig", packedSignature(-7, attestationKey("other-leaf"), authData, clientDataHash)],
              ["x5c", [der("other-leaf"), der("root")]],
            ]),
        ),
      ).rejects.toThrow("issuer mismatch");
    } finally {
      await db.close();
    }
  });

  test("packed x5c rejects an expired leaf certificate", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "x5c-expired@owlgraduation.example");
      const cred = newCredential();
      await expect(
        registerWith(
          db,
          userId,
          cred,
          "packed",
          (authData, clientDataHash) =>
            new Map<CborValue, CborValue>([
              ["alg", -7],
              ["sig", packedSignature(-7, attestationKey("expired-leaf"), authData, clientDataHash)],
              ["x5c", [der("expired-leaf"), der("root")]],
            ]),
        ),
      ).rejects.toThrow("expired or not yet valid");
    } finally {
      await db.close();
    }
  });

  test("packed x5c rejects a CA-flagged leaf certificate", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "x5c-ca@owlgraduation.example");
      const cred = newCredential();
      await expect(
        registerWith(
          db,
          userId,
          cred,
          "packed",
          (authData, clientDataHash) =>
            new Map<CborValue, CborValue>([
              ["alg", -7],
              ["sig", packedSignature(-7, attestationKey("ca-leaf"), authData, clientDataHash)],
              ["x5c", [der("ca-leaf"), der("root")]],
            ]),
        ),
      ).rejects.toThrow("must not be a CA");
    } finally {
      await db.close();
    }
  });

  test("packed x5c rejects a tampered signature", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "x5c-tamper@owlgraduation.example");
      const cred = newCredential();
      await expect(
        registerWith(db, userId, cred, "packed", (authData, clientDataHash) => {
          const sig = packedSignature(-7, attestationKey("leaf"), authData, clientDataHash);
          sig[0] = (sig[0] as number) ^ 0xff;
          return new Map<CborValue, CborValue>([
            ["alg", -7],
            ["sig", sig],
            ["x5c", [der("leaf"), der("root")]],
          ]);
        }),
      ).rejects.toThrow("Attestation signature is invalid.");
    } finally {
      await db.close();
    }
  });

  test("packed x5c with an RSA leaf (RS256) registers", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "x5c-rsa@owlgraduation.example");
      const cred = newCredential();
      const storedId = await registerWith(
        db,
        userId,
        cred,
        "packed",
        (authData, clientDataHash) =>
          new Map<CborValue, CborValue>([
            ["alg", -257],
            ["sig", packedSignature(-257, attestationKey("rsa-leaf"), authData, clientDataHash)],
            ["x5c", [der("rsa-leaf"), der("rsa-root")]],
          ]),
      );
      const row = await storedPasskey(db, storedId);
      expect(row?.attestation_fmt).toBe("packed");
    } finally {
      await db.close();
    }
  });

  test("fido-u2f with a valid attestation certificate registers", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "u2f@owlgraduation.example");
      const cred = newCredential();
      const rpIdHash = createHash("sha256").update(RP_ID).digest();
      const storedId = await registerWith(
        db,
        userId,
        cred,
        "fido-u2f",
        (_authData, clientDataHash) =>
          new Map<CborValue, CborValue>([
            ["sig", u2fSignature(attestationKey("leaf"), new Uint8Array(rpIdHash), clientDataHash, cred)],
            ["x5c", [der("leaf")]],
          ]),
      );
      const row = await storedPasskey(db, storedId);
      expect(row?.attestation_fmt).toBe("fido-u2f");
    } finally {
      await db.close();
    }
  });

  test("fido-u2f rejects a tampered signature", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "u2f-tamper@owlgraduation.example");
      const cred = newCredential();
      const rpIdHash = createHash("sha256").update(RP_ID).digest();
      await expect(
        registerWith(db, userId, cred, "fido-u2f", (_authData, clientDataHash) => {
          const sig = u2fSignature(attestationKey("leaf"), new Uint8Array(rpIdHash), clientDataHash, cred);
          sig[sig.length - 1] = (sig[sig.length - 1] as number) ^ 0xff;
          return new Map<CborValue, CborValue>([
            ["sig", sig],
            ["x5c", [der("leaf")]],
          ]);
        }),
      ).rejects.toThrow("FIDO U2F attestation signature is invalid.");
    } finally {
      await db.close();
    }
  });

  test("fido-u2f rejects a signature over a different credential id", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "u2f-other@owlgraduation.example");
      const cred = newCredential();
      const other = newCredential();
      const rpIdHash = createHash("sha256").update(RP_ID).digest();
      await expect(
        registerWith(
          db,
          userId,
          cred,
          "fido-u2f",
          (_authData, clientDataHash) =>
            new Map<CborValue, CborValue>([
              ["sig", u2fSignature(attestationKey("leaf"), new Uint8Array(rpIdHash), clientDataHash, other)],
              ["x5c", [der("leaf")]],
            ]),
        ),
      ).rejects.toThrow("FIDO U2F attestation signature is invalid.");
    } finally {
      await db.close();
    }
  });

  test("fido-u2f rejects an empty certificate list", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "u2f-empty@owlgraduation.example");
      const cred = newCredential();
      await expect(
        registerWith(
          db,
          userId,
          cred,
          "fido-u2f",
          () =>
            new Map<CborValue, CborValue>([
              ["sig", new Uint8Array([1, 2, 3])],
              ["x5c", []],
            ]),
        ),
      ).rejects.toThrow("exactly one certificate");
    } finally {
      await db.close();
    }
  });

  test("platform formats that need external trust anchors are rejected", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "fmt@owlgraduation.example");
      for (const fmt of ["android-key", "tpm", "apple", "android-safetynet"]) {
        const cred = newCredential();
        await expect(
          registerWith(db, userId, cred, fmt, () => new Map<CborValue, CborValue>()),
        ).rejects.toThrow(`Unsupported attestation format: ${fmt}.`);
      }
    } finally {
      await db.close();
    }
  });

  test("fmt none with a non-empty attestation statement is rejected", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "none-bad@owlgraduation.example");
      const cred = newCredential();
      await expect(
        registerWith(db, userId, cred, "none", () => new Map<CborValue, CborValue>([["alg", -7]])),
      ).rejects.toThrow("must have an empty attestation statement");
    } finally {
      await db.close();
    }
  });

  test("packed attestation missing sig or alg is rejected", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "packed-missing@owlgraduation.example");
      const cred = newCredential();
      await expect(
        registerWith(db, userId, cred, "packed", () => new Map<CborValue, CborValue>()),
      ).rejects.toThrow("missing alg");
      const cred2 = newCredential();
      await expect(
        registerWith(db, userId, cred2, "packed", () => new Map<CborValue, CborValue>([["alg", -7]])),
      ).rejects.toThrow("missing packed attestation signature");
    } finally {
      await db.close();
    }
  });

  test("registration still rejects a wrong origin and a wrong rpIdHash", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "origin@owlgraduation.example");
      const cred = newCredential();
      await expect(
        registerWith(db, userId, cred, "none", () => new Map<CborValue, CborValue>(), {
          origin: "https://evil.example",
        }),
      ).rejects.toThrow("clientData origin mismatch.");
      const cred2 = newCredential();
      const wrongRpIdHash = createHash("sha256").update("other.example").digest();
      const tampered = new Uint8Array(cred2.authData);
      tampered.set(wrongRpIdHash, 0);
      await expect(
        registerWith(db, userId, cred2, "none", () => new Map<CborValue, CborValue>(), {
          authData: tampered,
        }),
      ).rejects.toThrow("rpIdHash mismatch.");
    } finally {
      await db.close();
    }
  });
});
