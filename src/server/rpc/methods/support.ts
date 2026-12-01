/**
 * `support.*`: helpdesk ticketing for members and staff.
 *
 * The RPC dispatcher only accepts one identity scope per method, but support
 * is dual-scope (a member files and follows their own tickets; staff work the
 * queue), so the dual-scope methods are declared `public` and resolve the
 * caller themselves via {@link resolveCaller}: exactly one of the two session
 * cookies is accepted, the CSRF token is verified in constant time, and
 * members are then restricted to their own tickets at the row level.
 * Staff-only methods (`support.assign`, `support.setStatus`) use the
 * dispatcher's `users` scope and grant check instead.
 *
 * Security invariants: a member can never see another member's ticket or an
 * internal note, and can never send an internal note; staff replies and
 * assignment require `support:reply` / `support:assign`.
 */

import { audit } from "../../audit";
import { hasGrant, loadGrants } from "../../auth/rbac";
import { findSession, SESSION_COOKIE, type SessionScope, safeEqual } from "../../auth/sessions";
import { callerLocale, loadModuleTranslator, type ModuleI18nDomain, msg } from "../../content/i18n";
import {
  addMessage,
  assignTicket,
  canSeeTicket,
  createTicket,
  getThread,
  getTicket,
  listTickets,
  type RequesterScope,
  SUPPORT_PRIORITIES,
  SUPPORT_STATUSES,
  setTicketStatus,
} from "../../content/support";
import { method, RPC_ERRORS, type RpcContext, RpcError, type RpcRegistry, readCookie } from "../core";
import { bool, int, oneOf, optStr, str } from "../params";

type P = Record<string, unknown>;

/** An authenticated caller in either identity scope, with their locale. */
export interface Caller {
  scope: SessionScope;
  ownerId: string;
  grants: ReadonlySet<string>;
  locale: string;
}

/**
 * Resolves the caller of a dual-scope (`public`) method from the session
 * cookies: `users` first, then `members`. The CSRF token is verified in
 * constant time, exactly as the dispatcher does for scoped methods.
 * @param ctx - request context.
 * @returns the caller, with grants (empty for members) and personal locale.
 * @throws `unauthenticated` when neither scope presents a valid session.
 */
export async function resolveCaller(ctx: RpcContext): Promise<Caller> {
  const csrf = ctx.req.headers.get("x-csrf-token") ?? "";
  for (const scope of ["users", "members"] as const) {
    const session = await findSession(ctx.db, scope, readCookie(ctx.req, SESSION_COOKIE[scope]));
    if (!session) {
      continue;
    }
    if (!safeEqual(csrf, session.csrfToken)) {
      continue;
    }
    const grants = scope === "users" ? await loadGrants(ctx.db, session.ownerId) : new Set<string>();
    return {
      scope,
      ownerId: session.ownerId,
      grants,
      locale: await callerLocale(ctx.db, scope, session.ownerId, ctx.site.defaultLocale),
    };
  }
  // Untranslated on purpose: the dispatcher's own `unauthenticated` errors are
  // the raw English string (see `src/server/rpc/core.ts`), and an anonymous
  // caller has no locale to translate into — translating with the site default
  // locale rendered this in Indonesian while every other method says
  // "Authentication required".
  throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
}

/**
 * Builds the module translator for an already-resolved caller.
 * @param ctx - request context.
 * @param caller - resolved caller carrying their locale.
 * @returns the translator for the caller's locale.
 */
export async function translatorFor(ctx: RpcContext, domain: ModuleI18nDomain, caller: Caller) {
  return loadModuleTranslator(ctx.db, {
    locale: caller.locale,
    defaultLocale: ctx.site.defaultLocale,
    domain,
    themesDir: ctx.config.themesDir,
    themeSlug: ctx.site.activeTheme,
  });
}

/**
 * Builds the module translator for a scoped (`users`) method from the session owner.
 * @param ctx - request context (must carry a `users` session).
 * @returns the translator for the staff caller's locale.
 */
export async function staffTranslator(ctx: RpcContext, domain: ModuleI18nDomain) {
  const ownerId = ctx.session?.ownerId ?? "";
  return loadModuleTranslator(ctx.db, {
    locale: await callerLocale(ctx.db, "users", ownerId, ctx.site.defaultLocale),
    defaultLocale: ctx.site.defaultLocale,
    domain,
    themesDir: ctx.config.themesDir,
    themeSlug: ctx.site.activeTheme,
  });
}

/**
 * Throws unless the caller holds any staff support grant.
 * @throws `forbidden` with the translated missing-grant message.
 */
export function requireAnySupportGrant(caller: Caller, t: Awaited<ReturnType<typeof translatorFor>>): void {
  for (const grant of ["support:read", "support:reply", "support:assign"]) {
    if (hasGrant(caller.grants, grant)) {
      return;
    }
  }
  throw new RpcError(RPC_ERRORS.forbidden, msg(t, "Missing grant: {{grant}}", { grant: "support:read" }));
}

/** Support methods. */
export const supportMethods: RpcRegistry = {
  "support.list": method<P>({
    auth: "public",
    module: "support",
    async handler(p, ctx) {
      const caller = await resolveCaller(ctx);
      const t = await translatorFor(ctx, "support", caller);
      if (caller.scope === "users" && !hasGrant(caller.grants, "support:read")) {
        throw new RpcError(
          RPC_ERRORS.forbidden,
          msg(t, "Missing grant: {{grant}}", { grant: "support:read" }),
        );
      }
      return listTickets(
        ctx.db,
        caller.scope as RequesterScope,
        caller.ownerId,
        {
          limit: int(p, "limit", 1, 100, 20),
          cursor: optStr(p, "cursor", 2048),
          assigneeId: caller.scope === "users" && p.assignedToMe === true ? caller.ownerId : undefined,
          queueOnly: caller.scope === "users" ? bool(p, "queueOnly", false) : undefined,
          status: p.status === undefined ? undefined : oneOf(p, "status", SUPPORT_STATUSES),
          categoryId: optStr(p, "categoryId", 36) ?? undefined,
        },
        t,
      );
    },
  }),

  "support.create": method<P>({
    auth: "public",
    module: "support",
    async handler(p, ctx) {
      const caller = await resolveCaller(ctx);
      const t = await translatorFor(ctx, "support", caller);
      if (caller.scope === "users") {
        requireAnySupportGrant(caller, t);
      }
      const ticket = await createTicket(
        ctx.db,
        caller.scope as RequesterScope,
        caller.ownerId,
        {
          subject: str(p, "subject", 255),
          categoryId: str(p, "categoryId", 36),
          priority: oneOf(p, "priority", SUPPORT_PRIORITIES, "normal"),
          body: str(p, "body", 10000),
          eventId: optStr(p, "eventId", 36),
          productId: optStr(p, "productId", 36),
          invoiceId: optStr(p, "invoiceId", 36),
        },
        t,
      );
      await audit(ctx.db, {
        actorUserId: caller.scope === "users" ? caller.ownerId : null,
        action: "support.create",
        resourceType: "support_ticket",
        resourceId: ticket.id,
        after: { subject: ticket.subject, categoryId: ticket.categoryId, priority: ticket.priority },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return ticket;
    },
  }),

  "support.reply": method<P>({
    auth: "public",
    module: "support",
    async handler(p, ctx) {
      const caller = await resolveCaller(ctx);
      const t = await translatorFor(ctx, "support", caller);
      const ticket = await getTicket(ctx.db, str(p, "ticketId", 36));
      if (!ticket) {
        throw new RpcError(RPC_ERRORS.notFound, msg(t, "Ticket not found"));
      }
      if (caller.scope === "members") {
        if (!canSeeTicket("members", caller.ownerId, ticket)) {
          throw new RpcError(RPC_ERRORS.forbidden, msg(t, "You can only reply to your own tickets"));
        }
      } else if (!hasGrant(caller.grants, "support:reply")) {
        throw new RpcError(
          RPC_ERRORS.forbidden,
          msg(t, "Missing grant: {{grant}}", { grant: "support:reply" }),
        );
      }
      const message = await addMessage(
        ctx.db,
        caller.scope as RequesterScope,
        caller.ownerId,
        { ticketId: ticket.id, body: str(p, "body", 10000), isInternal: bool(p, "internal", false) },
        t,
      );
      await audit(ctx.db, {
        actorUserId: caller.scope === "users" ? caller.ownerId : null,
        action: "support.reply",
        resourceType: "support_ticket",
        resourceId: ticket.id,
        after: { messageId: message.id, isInternal: message.isInternal },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return message;
    },
  }),

  "support.assign": method<P>({
    auth: "users",
    grant: "support:assign",
    module: "support",
    async handler(p, ctx) {
      const t = await staffTranslator(ctx, "support");
      const ticket = await assignTicket(ctx.db, str(p, "ticketId", 36), str(p, "assigneeId", 36), t);
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "support.assign",
        resourceType: "support_ticket",
        resourceId: ticket.id,
        after: { assigneeId: ticket.assigneeId },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return ticket;
    },
  }),

  "support.setStatus": method<P>({
    auth: "users",
    grant: "support:reply",
    module: "support",
    async handler(p, ctx) {
      const t = await staffTranslator(ctx, "support");
      const before = await getTicket(ctx.db, str(p, "ticketId", 36));
      const ticket = await setTicketStatus(
        ctx.db,
        str(p, "ticketId", 36),
        oneOf(p, "status", SUPPORT_STATUSES),
        t,
      );
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "support.setStatus",
        resourceType: "support_ticket",
        resourceId: ticket.id,
        before: { status: before?.status },
        after: { status: ticket.status },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return ticket;
    },
  }),

  "support.getThread": method<P>({
    auth: "public",
    module: "support",
    async handler(p, ctx) {
      const caller = await resolveCaller(ctx);
      const t = await translatorFor(ctx, "support", caller);
      const ticket = await getTicket(ctx.db, str(p, "ticketId", 36));
      if (!ticket) {
        throw new RpcError(RPC_ERRORS.notFound, msg(t, "Ticket not found"));
      }
      if (caller.scope === "members") {
        if (!canSeeTicket("members", caller.ownerId, ticket)) {
          throw new RpcError(RPC_ERRORS.forbidden, msg(t, "You can only view your own tickets"));
        }
      } else if (!hasGrant(caller.grants, "support:read")) {
        throw new RpcError(
          RPC_ERRORS.forbidden,
          msg(t, "Missing grant: {{grant}}", { grant: "support:read" }),
        );
      }
      const thread = await getThread(ctx.db, ticket.id, caller.scope === "users");
      if (!thread) {
        throw new RpcError(RPC_ERRORS.notFound, msg(t, "Ticket not found"));
      }
      return thread;
    },
  }),
};
