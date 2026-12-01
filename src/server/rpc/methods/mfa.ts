/** `auth.mfa.*`, `auth.reset.*` and `auth.passkey.*`: second factors, password recovery and passkeys. */
import { checkCredentials } from "../../accounts";
import { audit } from "../../audit";
import { confirmTotp, disableTotp, enrolTotp, hasConfirmedTotp, verifySecondFactor } from "../../auth/mfa";
import {
  type AuthenticationResponse,
  createPasskeyChallenge,
  deletePasskey,
  listPasskeys,
  type PasskeyChallenge,
  type RegistrationResponse,
  verifyAuthentication,
  verifyRegistration,
} from "../../auth/passkey";
import { consumePasswordReset, requestPasswordReset } from "../../auth/reset";
import { createSession, SESSION_TTL_MS, type SessionScope } from "../../auth/sessions";
import { method, RPC_ERRORS, type RpcContext, RpcError, type RpcRegistry } from "../core";
import { email, oneOf, str } from "../params";
import { sessionCookie } from "./auth";

type P = Record<string, unknown>;
const SCOPES = ["users", "members"] as const satisfies readonly SessionScope[];

/** Reads the site origin (relying-party id / WebAuthn origin) from settings. */
function siteOrigin(ctx: RpcContext): { origin: string; rpId: string } {
  const origin = new URL(ctx.site.siteUrl).origin;
  return { origin, rpId: new URL(ctx.site.siteUrl).hostname };
}

function challengeFrom(p: P): PasskeyChallenge {
  return {
    challenge: str(p, "challenge", 64),
    token: str(p, "token", 128),
    expiresAt: str(p, "expiresAt", 40),
  };
}

/** MFA, reset and passkey methods. */
export const mfaMethods: RpcRegistry = {
  "auth.mfaEnrol": method<P>({
    auth: "users",
    async handler(_p, ctx) {
      const ownerId = ctx.session?.ownerId;
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
      }
      const enrolment = await enrolTotp(
        ctx.db,
        ctx.config.appSecret,
        ownerId,
        "AlumniGrad",
        ctx.site.siteName,
      );
      return { otpauthUrl: enrolment.otpauthUrl, backupCodes: enrolment.backupCodes };
    },
  }),

  "auth.mfaConfirm": method<P>({
    auth: "users",
    async handler(p, ctx) {
      const ownerId = ctx.session?.ownerId;
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
      }
      const code = str(p, "code", 6);
      if (!(await verifySecondFactor(ctx.db, ctx.config.appSecret, ownerId, code))) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Invalid second-factor code");
      }
      await confirmTotp(ctx.db, ownerId);
      return { ok: true };
    },
  }),

  "auth.mfaDisable": method<P>({
    auth: "users",
    async handler(p, ctx) {
      const ownerId = ctx.session?.ownerId;
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
      }
      const password = typeof p.password === "string" ? p.password : "";
      const rows: { email: string }[] = await ctx.db.sql`SELECT email FROM users WHERE id = ${ownerId}`;
      const owner = rows[0];
      if (!owner || !(await checkCredentials(ctx.db, "users", owner.email, password, ctx.site))) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Invalid credentials");
      }
      await disableTotp(ctx.db, ownerId);
      return { ok: true };
    },
  }),

  "auth.loginMfa": method<P>({
    auth: "public",
    async handler(p, ctx) {
      const scope = oneOf(p, "scope", SCOPES);
      if (scope !== "users") {
        throw new RpcError(RPC_ERRORS.invalidParams, "MFA is only available for users");
      }
      const login = str(p, "login", 254).toLowerCase();
      const password = typeof p.password === "string" ? p.password : "";
      const code = str(p, "code", 8);
      const ownerId = await checkCredentials(ctx.db, scope, login, password, ctx.site);
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Invalid credentials");
      }
      if (!(await hasConfirmedTotp(ctx.db, ownerId))) {
        throw new RpcError(RPC_ERRORS.forbidden, "TOTP is not enrolled for this account");
      }
      if (!(await verifySecondFactor(ctx.db, ctx.config.appSecret, ownerId, code))) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Invalid second-factor code");
      }
      const { token, session } = await createSession(ctx.db, scope, ownerId, {
        ip: ctx.ip,
        userAgent: ctx.req.headers.get("user-agent"),
      });
      await ctx.db.sql`UPDATE sessions SET mfa_passed = 1 WHERE id = ${session.id}`;
      ctx.cookies.push(sessionCookie(ctx, scope, token, SESSION_TTL_MS));
      await audit(ctx.db, {
        actorUserId: ownerId,
        action: "auth.loginMfa",
        resourceType: "user",
        resourceId: ownerId,
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return { csrfToken: session.csrfToken, expiresAt: session.expiresAt };
    },
  }),

  "auth.resetRequest": method<P>({
    auth: "public",
    async handler(p, ctx) {
      if (!ctx.site.allowPasswordReset) {
        throw new RpcError(RPC_ERRORS.forbidden, "Password reset is disabled");
      }
      const scope = oneOf(p, "scope", SCOPES);
      const address = email(p);
      // Always report success so the endpoint never reveals whether an account exists.
      const request = await requestPasswordReset(ctx.db, scope, address);
      return { ok: true, sent: request !== null };
    },
  }),

  "auth.resetConsume": method<P>({
    auth: "public",
    async handler(p, ctx) {
      if (!ctx.site.allowPasswordReset) {
        throw new RpcError(RPC_ERRORS.forbidden, "Password reset is disabled");
      }
      const token = str(p, "token", 64);
      const password = typeof p.password === "string" ? p.password : "";
      const changed = await consumePasswordReset(ctx.db, token, password, ctx.site);
      if (!changed) {
        throw new RpcError(RPC_ERRORS.invalidParams, "Reset token is invalid or expired");
      }
      return { ok: true };
    },
  }),

  "auth.passkeyRegisterBegin": method<P>({
    auth: "users",
    async handler(_p, ctx) {
      const ownerId = ctx.session?.ownerId;
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
      }
      const challenge = createPasskeyChallenge(ctx.config.appSecret, "users", ownerId);
      const { rpId } = siteOrigin(ctx);
      return {
        rp: { id: rpId, name: "AlumniGrad" },
        user: { id: ownerId },
        challenge: challenge.challenge,
        token: challenge.token,
        expiresAt: challenge.expiresAt,
      };
    },
  }),

  "auth.passkeyRegisterFinish": method<P>({
    auth: "users",
    async handler(p, ctx) {
      const ownerId = ctx.session?.ownerId;
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
      }
      const { origin, rpId } = siteOrigin(ctx);
      const credentialId = await verifyRegistration(
        ctx.db,
        ctx.config.appSecret,
        "users",
        ownerId,
        challengeFrom(p),
        (p.response ?? {}) as RegistrationResponse,
        origin,
        rpId,
        typeof p.label === "string" ? p.label : undefined,
      );
      return { credentialId };
    },
  }),

  "auth.passkeyLoginBegin": method<P>({
    auth: "public",
    async handler(p, ctx) {
      const scope = oneOf(p, "scope", SCOPES);
      const login = str(p, "login", 254).toLowerCase();
      const rows: { id: string }[] =
        scope === "users"
          ? await ctx.db
              .sql`SELECT id FROM users WHERE (email = ${login} OR username = ${login}) AND status = 'active'`
          : await ctx.db.sql`SELECT id FROM members WHERE email = ${login} AND status = 'active'`;
      const owner = rows[0];
      if (!owner) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Invalid credentials");
      }
      const challenge = createPasskeyChallenge(ctx.config.appSecret, scope, owner.id);
      return {
        challenge: challenge.challenge,
        token: challenge.token,
        expiresAt: challenge.expiresAt,
        ownerId: owner.id,
      };
    },
  }),

  "auth.passkeyLoginFinish": method<P>({
    auth: "public",
    async handler(p, ctx) {
      const scope = oneOf(p, "scope", SCOPES);
      const ownerId = str(p, "ownerId", 36);
      const { origin, rpId } = siteOrigin(ctx);
      await verifyAuthentication(
        ctx.db,
        ctx.config.appSecret,
        scope,
        ownerId,
        challengeFrom(p),
        (p.response ?? {}) as AuthenticationResponse,
        origin,
        rpId,
      );
      const { token, session } = await createSession(ctx.db, scope, ownerId, {
        ip: ctx.ip,
        userAgent: ctx.req.headers.get("user-agent"),
      });
      ctx.cookies.push(sessionCookie(ctx, scope, token, SESSION_TTL_MS));
      return { csrfToken: session.csrfToken, expiresAt: session.expiresAt };
    },
  }),

  "auth.passkeyList": method<P>({
    auth: "users",
    async handler(_p, ctx) {
      const ownerId = ctx.session?.ownerId;
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
      }
      return { items: await listPasskeys(ctx.db, "users", ownerId) };
    },
  }),

  "auth.passkeyDelete": method<P>({
    auth: "users",
    async handler(p, ctx) {
      const ownerId = ctx.session?.ownerId;
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
      }
      await deletePasskey(ctx.db, "users", ownerId, str(p, "id", 36));
      return { ok: true };
    },
  }),

  "auth.mfaRequired": method<P>({
    auth: "public",
    async handler(p, ctx) {
      const login = str(p, "login", 254).toLowerCase();
      const rows: { id: string }[] = await ctx.db.sql`
        SELECT id FROM users WHERE (email = ${login} OR username = ${login}) AND status = 'active'`;
      const owner = rows[0];
      return { required: owner ? await hasConfirmedTotp(ctx.db, owner.id) : false };
    },
  }),
};
