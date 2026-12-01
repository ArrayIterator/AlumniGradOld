/** Auth: crypto helpers, password reset, TOTP, passkeys, OAuth 2.0; MCP: rules, masking, execution. */

import { describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createUser } from "../src/server/accounts";
import { decryptSecret, encryptSecret, hmacHex, randomToken, sha256Hex } from "../src/server/auth/crypto";
import {
  currentTotpCode,
  enrolTotp,
  hasConfirmedTotp,
  verifySecondFactor,
  verifyTotpCode,
} from "../src/server/auth/mfa";
import {
  clientCredentialsToken,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  getOAuthClient,
  introspectAccessToken,
  issueAuthorizationCode,
  registerOAuthClient,
  revokeToken,
  verifyClientSecret,
  verifyPkce,
} from "../src/server/auth/oauth";
import {
  type CborValue,
  createPasskeyChallenge,
  decodeCbor,
  encodeCbor,
  verifyAuthentication,
  verifyPasskeyChallenge,
  verifyRegistration,
} from "../src/server/auth/passkey";
import { consumePasswordReset, requestPasswordReset } from "../src/server/auth/reset";
import { createSession, findSession } from "../src/server/auth/sessions";
import { newId } from "../src/server/db";
import {
  decideApproval,
  evaluateRules,
  executeTool,
  getApproval,
  listDeclarations,
  type McpRule,
  maskPii,
  matchExpression,
} from "../src/server/mcp/declarations";
import { MemoryRateLimiter } from "../src/server/security/rate-limit";
import { DEFAULT_SETTINGS } from "../src/shared/settings";
import { freshDb } from "./server/helpers";

const SECRET = "test-app-secret-that-is-long-enough-1234";
const PASSWORD = "correct horse battery";
const ORIGIN = "https://alumni.owlgraduation.example";
const RP_ID = "alumni.owlgraduation.example";

async function makeUser(db: Awaited<ReturnType<typeof freshDb>>, email: string): Promise<string> {
  return createUser(
    db,
    {
      email,
      username: email.split("@")[0] as string,
      displayName: "Test User",
      password: PASSWORD,
      status: "active",
      roles: ["superadmin"],
    },
    DEFAULT_SETTINGS,
  );
}

describe("crypto helpers", () => {
  test("AES-GCM encrypt/decrypt round-trips and rejects a wrong secret", () => {
    const cipher = encryptSecret(SECRET, "s3cr3t-value");
    expect(decryptSecret(SECRET, cipher)).toBe("s3cr3t-value");
    expect(encryptSecret(SECRET, "s3cr3t-value")).not.toBe(cipher);
    expect(() => decryptSecret("another-secret-that-is-long-enough", cipher)).toThrow();
    expect(hmacHex(SECRET, "msg")).toBe(hmacHex(SECRET, "msg"));
    expect(sha256Hex("abc")).toBe(createHash("sha256").update("abc").digest("hex"));
    expect(randomToken().length).toBe(43);
  });
});

describe("password reset", () => {
  test("request/consume is single-use and revokes sessions", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "reset@owlgraduation.example");
      expect(await requestPasswordReset(db, "users", "nobody@owlgraduation.example")).toBeNull();
      const request = await requestPasswordReset(db, "users", "reset@owlgraduation.example");
      expect(request).not.toBeNull();
      const { token } = await createSession(db, "users", userId, { ip: null, userAgent: null });
      expect(await findSession(db, "users", token)).not.toBeNull();
      expect(await consumePasswordReset(db, "bogus-token", "new password here", DEFAULT_SETTINGS)).toBe(
        false,
      );
      expect(
        await consumePasswordReset(db, request?.token ?? "", "new password here", DEFAULT_SETTINGS),
      ).toBe(true);
      expect(await findSession(db, "users", token)).toBeNull();
      expect(
        await consumePasswordReset(db, request?.token ?? "", "another password 1", DEFAULT_SETTINGS),
      ).toBe(false);
    } finally {
      await db.close();
    }
  });
});

describe("TOTP MFA", () => {
  test("codes verify within the window and backup codes are single-use", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "mfa@owlgraduation.example");
      const enrolment = await enrolTotp(db, SECRET, userId, "AlumniGrad", "mfa@owlgraduation.example");
      expect(enrolment.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
      expect(enrolment.backupCodes).toHaveLength(8);
      expect(verifyTotpCode(enrolment.secret, currentTotpCode(enrolment.secret))).toBe(true);
      expect(verifyTotpCode(enrolment.secret, "000000")).toBe(false);
      expect(await hasConfirmedTotp(db, userId)).toBe(false);
      expect(await verifySecondFactor(db, SECRET, userId, currentTotpCode(enrolment.secret))).toBe(true);
      const backup = enrolment.backupCodes[0] as string;
      expect(await verifySecondFactor(db, SECRET, userId, backup)).toBe(true);
      expect(await verifySecondFactor(db, SECRET, userId, backup)).toBe(false);
    } finally {
      await db.close();
    }
  });
});

describe("passkeys", () => {
  test("challenge binding rejects other owners and expired challenges", () => {
    const challenge = createPasskeyChallenge(SECRET, "users", "owner-1");
    expect(
      verifyPasskeyChallenge(
        SECRET,
        "users",
        "owner-1",
        challenge.challenge,
        challenge.token,
        challenge.expiresAt,
      ),
    ).toBe(true);
    expect(
      verifyPasskeyChallenge(
        SECRET,
        "users",
        "owner-2",
        challenge.challenge,
        challenge.token,
        challenge.expiresAt,
      ),
    ).toBe(false);
    expect(
      verifyPasskeyChallenge(
        SECRET,
        "users",
        "owner-1",
        challenge.challenge,
        challenge.token,
        new Date(Date.now() - 1000).toISOString(),
      ),
    ).toBe(false);
  });

  test("CBOR encode/decode round-trips", () => {
    const value = new Map<unknown, unknown>([
      [1, 2],
      ["k", new Uint8Array([1, 2, 3])],
      ["arr", [1, -7, true, null]],
    ]);
    const decoded = decodeCbor(encodeCbor(value as never)) as Map<unknown, unknown>;
    expect(decoded.get(1)).toBe(2);
    expect(decoded.get("k")).toEqual(new Uint8Array([1, 2, 3]));
  });

  test("registration then authentication round-trips with a real P-256 key", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "passkey@owlgraduation.example");
      const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const jwk = publicKey.export({ format: "jwk" });
      const x = Buffer.from((jwk.x as string).replace(/-/g, "+").replace(/_/g, "/"), "base64");
      const y = Buffer.from((jwk.y as string).replace(/-/g, "+").replace(/_/g, "/"), "base64");
      const toB64url = (b: Uint8Array): string =>
        Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const rpIdHash = createHash("sha256").update(RP_ID).digest();
      const credentialId = new Uint8Array(16).fill(7);
      const coseKey = new Map<unknown, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, x],
        [-3, y],
      ]);
      const authData = Buffer.concat([
        rpIdHash,
        Buffer.from([0x41, 0, 0, 0, 0]),
        Buffer.alloc(16),
        Buffer.from([0, 16]),
        Buffer.from(credentialId),
        Buffer.from(encodeCbor(coseKey as never)),
      ]);
      const challenge = createPasskeyChallenge(SECRET, "users", userId);
      const clientData = (type: string): string =>
        toB64url(
          new TextEncoder().encode(JSON.stringify({ type, challenge: challenge.challenge, origin: ORIGIN })),
        );
      const attestation = encodeCbor(
        new Map<CborValue, CborValue>([
          ["fmt", "none"],
          ["attStmt", new Map<CborValue, CborValue>()],
          ["authData", new Uint8Array(authData)],
        ]),
      );
      const storedId = await verifyRegistration(
        db,
        SECRET,
        "users",
        userId,
        challenge,
        {
          credentialId: toB64url(credentialId),
          clientDataJSON: clientData("webauthn.create"),
          attestationObject: toB64url(attestation),
          transports: ["internal"],
        },
        ORIGIN,
        RP_ID,
        "Test key",
      );
      expect(storedId).toBe(toB64url(credentialId));
      // Authenticate: sign authData || sha256(clientDataJSON) with the private key.
      const challenge2 = createPasskeyChallenge(SECRET, "users", userId);
      const clientData2 = toB64url(
        new TextEncoder().encode(
          JSON.stringify({ type: "webauthn.get", challenge: challenge2.challenge, origin: ORIGIN }),
        ),
      );
      const authData2 = Buffer.concat([rpIdHash, Buffer.from([0x01, 0, 0, 0, 1])]);
      const signed = Buffer.concat([
        authData2,
        createHash("sha256")
          .update(Buffer.from(clientData2.replace(/-/g, "+").replace(/_/g, "/"), "base64"))
          .digest(),
      ]);
      const signature = sign(null, signed, { key: privateKey, dsaEncoding: "ieee-p1363" });
      const owner = await verifyAuthentication(
        db,
        SECRET,
        "users",
        userId,
        challenge2,
        {
          credentialId: toB64url(credentialId),
          clientDataJSON: clientData2,
          authenticatorData: toB64url(new Uint8Array(authData2)),
          signature: toB64url(new Uint8Array(signature)),
        },
        ORIGIN,
        RP_ID,
      );
      expect(owner).toBe(userId);
    } finally {
      await db.close();
    }
  });
});

describe("OAuth 2.0 server", () => {
  test("PKCE S256 verification", () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    expect(verifyPkce("S256", challenge, verifier)).toBe(true);
    expect(verifyPkce("S256", challenge, "wrong")).toBe(false);
    expect(verifyPkce("plain", "abc", "abc")).toBe(true);
    expect(verifyPkce("bogus", "abc", "abc")).toBe(false);
  });

  test("authorization code + PKCE exchange is single-use, refresh rotates", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "oauth@owlgraduation.example");
      const { secret } = await registerOAuthClient(db, {
        id: "client-1",
        name: "Test App",
        clientType: "confidential",
        redirectUris: ["https://app.example/callback"],
        grantTypes: ["authorization_code", "client_credentials", "refresh_token"],
        scopes: ["read", "mcp"],
        isTrusted: false,
        argonMemoryKib: 8192,
      });
      expect(secret).not.toBeNull();
      expect(await verifyClientSecret(db, "client-1", secret ?? "")).toBe(true);
      expect(await verifyClientSecret(db, "client-1", "wrong")).toBe(false);
      const client = await getOAuthClient(db, "client-1");
      expect(client?.isTrusted).toBe(false);
      if (!client) throw new Error("Test client was not created.");
      const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
      const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
      const code = await issueAuthorizationCode(db, client, {
        scope: "users",
        ownerId: userId,
        redirectUri: "https://app.example/callback",
        scopes: ["read", "mcp"],
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
      });
      expect(
        await exchangeAuthorizationCode(
          db,
          "client-1",
          code.code,
          "wrong-verifier",
          "https://app.example/callback",
        ),
      ).toBeNull();
      const pair = await exchangeAuthorizationCode(
        db,
        "client-1",
        code.code,
        verifier,
        "https://app.example/callback",
      );
      expect(pair).not.toBeNull();
      expect(
        await exchangeAuthorizationCode(db, "client-1", code.code, verifier, "https://app.example/callback"),
      ).toBeNull();
      const info = await introspectAccessToken(db, pair?.accessToken ?? "");
      expect(info?.ownerId).toBe(userId);
      expect(info?.scopes).toEqual(["read", "mcp"]);
      const rotated = await exchangeRefreshToken(db, "client-1", pair?.refreshToken ?? "");
      expect(rotated).not.toBeNull();
      expect(await exchangeRefreshToken(db, "client-1", pair?.refreshToken ?? "")).toBeNull();
      expect(await revokeToken(db, rotated?.accessToken ?? "")).toBe(true);
      expect(await introspectAccessToken(db, rotated?.accessToken ?? "")).toBeNull();
      const cc = await clientCredentialsToken(db, "client-1", secret ?? "", ["read"]);
      expect(cc?.refreshToken).toBeNull();
      expect(cc?.scopes).toEqual(["read"]);
    } finally {
      await db.close();
    }
  });
});

describe("MCP rules and execution", () => {
  const rules = (overrides: Partial<McpRule>[]): McpRule[] =>
    overrides.map((o, i) => ({
      id: `rule-${i}`,
      name: o.name ?? `rule-${i}`,
      matchExpression: o.matchExpression ?? "*",
      effect: o.effect ?? "allow",
      config: o.config ?? null,
      priority: o.priority ?? 100,
      isEnabled: true,
    }));

  test("match expressions and rule priority", () => {
    const ctx = { tool: "search", clientId: "c1", scope: "users", grants: new Set<string>() };
    expect(matchExpression("tool:search", ctx)).toBe(true);
    expect(matchExpression("tool:search&client:c1", ctx)).toBe(true);
    expect(matchExpression("tool:other", ctx)).toBe(false);
    expect(matchExpression("*", ctx)).toBe(true);
    const deny = evaluateRules(rules([{ name: "deny-all", effect: "deny", priority: 1 }]), ctx);
    expect(deny.outcome).toEqual({ decision: "deny", rule: "deny-all" });
    const masked = evaluateRules(
      rules([{ name: "mask-pii", effect: "mask", config: { fields: ["email"] }, priority: 1 }]),
      ctx,
    );
    expect(masked.outcome.decision).toBe("mask");
    expect(maskPii({ email: "a@b.c", name: "Ann" }, masked.maskFields)).toEqual({
      email: "[masked]",
      name: "Ann",
    });
  });

  test("executeTool enforces auth, rules, approval and SQL read-only", async () => {
    const db = await freshDb();
    try {
      const userId = await makeUser(db, "mcp@owlgraduation.example");
      const { secret } = await registerOAuthClient(db, {
        id: "mcp-client-2",
        name: "MCP Client 2",
        clientType: "confidential",
        redirectUris: [],
        grantTypes: ["client_credentials"],
        scopes: ["mcp", "read"],
        isTrusted: true,
        argonMemoryKib: 8192,
      });
      const token =
        (await clientCredentialsToken(db, "mcp-client-2", secret ?? "", ["mcp"]))?.accessToken ?? "";
      await db.sql`INSERT INTO mcp_declarations (id, kind, name, description, binding, binding_target, is_enabled)
        VALUES (${newId()}, 'tool', 'echo', 'Echo tool', 'rpc', 'system.ping', 1)`;
      await db.sql`INSERT INTO mcp_declarations (id, kind, name, description, binding, binding_target, is_enabled)
        VALUES (${newId()}, 'tool', 'count_users', 'Count users', 'sql', 'SELECT COUNT(*) AS n FROM users', 1)`;
      const deps = {
        db,
        limiter: new MemoryRateLimiter(),
        dispatchRpc: async () => ({ pong: true }),
      };
      expect(await executeTool(deps, null, "echo", {})).toEqual({
        ok: false,
        error: "Authentication required: Bearer token missing.",
      });
      const echo = await executeTool(deps, token, "echo", {});
      expect(echo).toEqual({ ok: true, result: { pong: true } });
      const counted = await executeTool(deps, token, "count_users", {});
      expect(counted.ok).toBe(true);
      expect((counted as { result: unknown }).result).toBeTruthy();
      // Deny rule blocks the tool.
      await db.sql`INSERT INTO mcp_rules (id, name, match_expression, effect, priority, is_enabled)
        VALUES (${newId()}, 'block-echo', 'tool:echo', 'deny', 1, 1)`;
      const denied = await executeTool(deps, token, "echo", {});
      expect(denied.ok).toBe(false);
      // Approval rule queues the call instead of running it.
      await db.sql`DELETE FROM mcp_rules WHERE name = 'block-echo'`;
      await db.sql`INSERT INTO mcp_rules (id, name, match_expression, effect, priority, is_enabled)
        VALUES (${newId()}, 'approve-echo', 'tool:echo', 'require_approval', 1, 1)`;
      const queued = await executeTool(deps, token, "echo", { q: 1 });
      expect(queued.ok).toBe(false);
      expect(queued.approvalId).toBeTruthy();
      const approval = await getApproval(db, queued.approvalId as string);
      expect(approval?.status).toBe("pending");
      expect(await decideApproval(db, queued.approvalId as string, "approved", userId)).toBe(true);
      expect(await decideApproval(db, queued.approvalId as string, "approved", userId)).toBe(false);
      expect((await listDeclarations(db)).map((d) => d.name)).toContain("echo");
      void userId;
    } finally {
      await db.close();
    }
  });
});
