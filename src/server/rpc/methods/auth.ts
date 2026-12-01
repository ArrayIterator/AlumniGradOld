/** `auth.*` and `member.register`: login, logout and session bootstrap for both identity scopes. */
import { checkCredentials, createMember } from "../../accounts";
import { audit } from "../../audit";
import { loadGrants, loadRoles } from "../../auth/rbac";
import {
  createSession,
  findSession,
  revokeSession,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  type SessionScope,
  safeEqual,
} from "../../auth/sessions";
import { toDbTime } from "../../db";
import { method, RPC_ERRORS, type RpcContext, RpcError, type RpcRegistry, readCookie } from "../core";
import { email, oneOf, optStr, str } from "../params";

const SCOPES = ["users", "members"] as const satisfies readonly SessionScope[];

/** Login attempts allowed per IP and per account within the window. */
export const LOGIN_LIMIT = { perIp: 20, perAccount: 5, windowMs: 15 * 60 * 1000 };

/** Builds a session cookie; `Secure` is set whenever the site is served over HTTPS. */
export function sessionCookie(ctx: RpcContext, scope: SessionScope, token: string, maxAgeMs: number): string {
  const secure = new URL(ctx.site.siteUrl).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE[scope]}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure}`;
}

function limit(ctx: RpcContext, key: string, max: number) {
  const decision = ctx.limiter.hit(key, max, LOGIN_LIMIT.windowMs);
  if (!decision.allowed) {
    throw new RpcError(RPC_ERRORS.rateLimited, "Too many attempts, try again later", {
      retryAfter: decision.retryAfter,
    });
  }
}

/**
 * Describes the owner of a session for `auth.session` / `user.me` / `member.profile`.
 * Personal `timezone` / `preferred_locale` fall back to the institutional defaults
 * in code when the row stores NULL (migration 0002 columns are nullable-with-default).
 * @throws when the owner row no longer exists.
 */
export async function describeAccount(ctx: RpcContext, scope: SessionScope, ownerId: string) {
  if (scope === "users") {
    const [u] = await ctx.db
      .sql`SELECT id, email, username, display_name, color_scheme, timezone, preferred_locale FROM users WHERE id = ${ownerId}`;
    if (!u) {
      throw new RpcError(RPC_ERRORS.notFound, "Account not found");
    }
    return {
      id: u.id,
      scope,
      // The username is the canonical login identifier for staff; members sign in by email.
      login: u.username,
      email: u.email,
      username: u.username,
      displayName: u.display_name,
      colorScheme: u.color_scheme,
      timezone: (u.timezone as string | null) ?? ctx.site.defaultTimezone,
      preferredLocale: (u.preferred_locale as string | null) ?? ctx.site.defaultLocale,
      roles: await loadRoles(ctx.db, ownerId),
      grants: [...(await loadGrants(ctx.db, ownerId))].sort(),
    };
  }
  const [m] = await ctx.db
    .sql`SELECT id, email, display_name, organization, timezone, preferred_locale FROM members WHERE id = ${ownerId}`;
  if (!m) {
    throw new RpcError(RPC_ERRORS.notFound, "Account not found");
  }
  return {
    id: m.id,
    scope,
    login: m.email,
    email: m.email,
    displayName: m.display_name,
    organization: m.organization,
    timezone: (m.timezone as string | null) ?? ctx.site.defaultTimezone,
    preferredLocale: (m.preferred_locale as string | null) ?? ctx.site.defaultLocale,
  };
}

async function describe(ctx: RpcContext, scope: SessionScope, ownerId: string) {
  return describeAccount(ctx, scope, ownerId);
}

/** Authentication methods. */
export const authMethods: RpcRegistry = {
  "auth.login": method<Record<string, unknown>>({
    auth: "public",
    async handler(p, ctx) {
      const scope = oneOf(p, "scope", SCOPES);
      const login = str(p, "login", 254).toLowerCase();
      const password = typeof p.password === "string" ? p.password : "";
      if (!password || password.length > 256) {
        throw new RpcError(RPC_ERRORS.invalidParams, "Invalid params: password", { field: "password" });
      }
      limit(ctx, `login:ip:${ctx.ip ?? "unknown"}`, LOGIN_LIMIT.perIp);
      limit(ctx, `login:${scope}:${login}`, LOGIN_LIMIT.perAccount);
      const ownerId = await checkCredentials(ctx.db, scope, login, password, ctx.site);
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Invalid credentials");
      }
      const { token, session } = await createSession(ctx.db, scope, ownerId, {
        ip: ctx.ip,
        userAgent: ctx.req.headers.get("user-agent"),
      });
      ctx.cookies.push(sessionCookie(ctx, scope, token, SESSION_TTL_MS));
      if (scope === "users") {
        await ctx.db.sql`UPDATE users SET last_seen_at = ${toDbTime(new Date())} WHERE id = ${ownerId}`;
        await audit(ctx.db, {
          actorUserId: ownerId,
          action: "auth.login",
          resourceType: "user",
          resourceId: ownerId,
          correlationId: ctx.correlationId,
          ip: ctx.ip,
        });
      }
      return {
        csrfToken: session.csrfToken,
        expiresAt: session.expiresAt,
        account: await describe(ctx, scope, ownerId),
      };
    },
  }),

  "auth.session": method<Record<string, unknown>>({
    auth: "public",
    async handler(p, ctx) {
      const scope = oneOf(p, "scope", SCOPES);
      const session = await findSession(ctx.db, scope, readCookie(ctx.req, SESSION_COOKIE[scope]));
      if (!session) {
        return null;
      }
      return {
        csrfToken: session.csrfToken,
        expiresAt: session.expiresAt,
        account: await describe(ctx, scope, session.ownerId),
      };
    },
  }),

  "auth.logout": method<Record<string, unknown>>({
    auth: "public",
    async handler(p, ctx) {
      const scope = oneOf(p, "scope", SCOPES);
      const session = await findSession(ctx.db, scope, readCookie(ctx.req, SESSION_COOKIE[scope]));
      if (session) {
        if (!safeEqual(ctx.req.headers.get("x-csrf-token") ?? "", session.csrfToken)) {
          throw new RpcError(RPC_ERRORS.forbidden, "Invalid CSRF token");
        }
        await revokeSession(ctx.db, session.id);
      }
      ctx.cookies.push(sessionCookie(ctx, scope, "", 0));
      return { ok: true };
    },
  }),

  "member.register": method<Record<string, unknown>>({
    auth: "public",
    async handler(p, ctx) {
      if (!ctx.site.allowMemberRegistration) {
        throw new RpcError(RPC_ERRORS.forbidden, "Member registration is closed");
      }
      limit(ctx, `register:ip:${ctx.ip ?? "unknown"}`, 10);
      const id = await createMember(
        ctx.db,
        {
          email: email(p),
          displayName: str(p, "displayName", 160),
          organization: optStr(p, "organization", 160),
          password: typeof p.password === "string" ? p.password : "",
          status: ctx.site.defaultRegistrationStatus,
        },
        ctx.site,
      );
      return { id, status: ctx.site.defaultRegistrationStatus };
    },
  }),
};
