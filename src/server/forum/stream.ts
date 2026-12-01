/**
 * Server-sent-events endpoint `GET /api/forum/stream` (SKILL §7).
 *
 * A live forum connection streams `forum.thread` events (new thread + opening
 * post) and `forum.post` events (new replies) to one authenticated subscriber,
 * plus a `connected` frame on open and a `heartbeat` frame every
 * {@link FORUM_HEARTBEAT_MS}. Reconnects send `Last-Event-ID` and receive the
 * buffered events they missed (at most {@link FORUM_EVENT_BUFFER_SIZE}).
 *
 * Security invariants: the endpoint is `GET`, so `EventSource` cannot send a
 * CSRF header — authentication therefore relies on the session cookie alone,
 * which is `HttpOnly; SameSite=Lax`, and on an `Origin` check mirroring the
 * RPC pipeline (a cross-origin page cannot open the stream with the victim's
 * cookies). Authorization is dual-scope like `event.register`: a `users`
 * session is tried first, then a `members` session — but only a caller holding
 * the `forum:read` grant is subscribed. Forum RPC is internal `users`-only and
 * members never receive grants, so an authenticated member gets `403`, never a
 * stream of posts they cannot read via RPC. Anonymous callers get `401`. The
 * `forum` module must be enabled (`503` otherwise). Subscribers may filter by
 * `?threadId=` or `?categoryId=`; unknown ids are `404`.
 */

import { resolveSiteForRequest } from "../../shared/settings";
import { hasGrant, loadGrants } from "../auth/rbac";
import { findSession, SESSION_COOKIE } from "../auth/sessions";
import type { AppServices } from "../rpc/core";
import { encodeForumEvent, type ForumStreamEvent, forumHub } from "./hub";

/** JSON error body for non-stream rejections. */
const reject = (message: string, status: number): Response =>
  Response.json({ error: message }, { status, headers: { "cache-control": "no-store" } });

/**
 * Creates the `GET /api/forum/stream` handler.
 * @param deps - app services (database + settings store).
 * @returns a handler returning `null` for paths it does not own.
 */
export function createForumStreamHandler(deps: AppServices) {
  return async (req: Request): Promise<Response | null> => {
    const url = new URL(req.url);
    if (url.pathname !== "/api/forum/stream") {
      return null;
    }
    if (req.method !== "GET") {
      return reject("Method not allowed", 405);
    }
    const { db, settings } = deps;
    // Resolve the site URL for this request: an unconfigured site is global,
    // so the origin check compares against the request's own origin.
    const site = resolveSiteForRequest(await settings.get(), req, deps.config.trustProxy);

    if (!(await settings.modules()).forum) {
      return reject("Module disabled: forum", 503);
    }

    const origin = req.headers.get("origin");
    if (origin && origin !== new URL(site.siteUrl).origin && origin !== new URL(req.url).origin) {
      return reject("Cross-origin request rejected", 403);
    }

    // Dual-scope auth, users first — mirrors the `auth: "any"` RPC rule.
    const userSession = await findSession(db, "users", readCookie(req, SESSION_COOKIE.users));
    const memberSession = userSession
      ? null
      : await findSession(db, "members", readCookie(req, SESSION_COOKIE.members));
    if (!userSession && !memberSession) {
      return reject("Authentication required", 401);
    }
    if (memberSession) {
      return reject("Members cannot read the forum", 403);
    }
    const session = userSession;
    if (!session) {
      return reject("Authentication required", 401);
    }
    const grants = await loadGrants(db, session.ownerId);
    if (!hasGrant(grants, "forum:read")) {
      return reject("Missing grant: forum:read", 403);
    }

    const threadId = url.searchParams.get("threadId");
    const categoryId = url.searchParams.get("categoryId");
    if (threadId !== null) {
      const [thread] = await db.sql`SELECT id FROM forum_threads WHERE id = ${threadId}`;
      if (!thread) {
        return reject("Thread not found", 404);
      }
    }
    if (categoryId !== null) {
      const [category] = await db.sql`SELECT id FROM forum_categories WHERE id = ${categoryId}`;
      if (!category) {
        return reject("Forum category not found", 404);
      }
    }

    const lastEventHeader = req.headers.get("last-event-id");
    // No header on a fresh connection: do not replay history. A header (even
    // `0`) means the client is reconnecting and wants what it missed.
    const resumeFrom =
      lastEventHeader === null ? null : Math.max(0, Number.parseInt(lastEventHeader, 10) || 0);

    const encoder = new TextEncoder();
    let cleanup: (() => void) | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const send = (event: ForumStreamEvent): void => {
          if (closed) {
            return;
          }
          try {
            controller.enqueue(encoder.encode(encodeForumEvent(event)));
          } catch {
            closed = true;
          }
        };
        const unsubscribe = forumHub.subscribe({
          id: crypto.randomUUID(),
          threadId,
          categoryId,
          send,
        });
        // `connected` is not a replayable event (id 0); it tells the client
        // the stream is live and which filter the server applied.
        send({
          id: 0,
          type: "connected",
          threadId,
          categoryId,
          data: {
            type: "connected",
            scope: "users",
            ...(threadId !== null ? { threadId } : {}),
            ...(categoryId !== null ? { categoryId } : {}),
          },
        });
        for (const event of resumeFrom === null
          ? []
          : forumHub.replaySince(resumeFrom, { threadId, categoryId })) {
          send(event);
        }
        const onAbort = (): void => {
          closed = true;
          unsubscribe();
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        };
        req.signal.addEventListener("abort", onAbort, { once: true });
        cleanup = () => {
          closed = true;
          req.signal.removeEventListener("abort", onAbort);
          unsubscribe();
        };
      },
      cancel() {
        cleanup?.();
        cleanup = null;
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  };
}

/** Reads a cookie value by name. */
function readCookie(req: Request, name: string): string | undefined {
  for (const part of req.headers.get("cookie")?.split(";") ?? []) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      return decodeURIComponent(rest.join("="));
    }
  }
  return undefined;
}
