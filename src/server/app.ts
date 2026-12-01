/**
 * HTTP request pipeline: canonical-host enforcement, security headers, JSON-RPC, theme assets,
 * maintenance mode and server-rendered public pages.
 */
import { join, normalize } from "node:path";
import { renderClientShell } from "../client/ssr";
import type { ClientBootstrap } from "../client/types.d";
import { isSiteUrlConfigured, resolveSiteForRequest, type Settings } from "../shared/settings";
import { findSession, SESSION_COOKIE } from "./auth/sessions";
import { toIcs, upcomingAgendas } from "./content/agenda";
import { listPublic } from "./content/articles";
import { createForumStreamHandler } from "./forum/stream";
import {
  enabledLocalesFor,
  errorPage,
  maintenancePage,
  type PublicRequest,
  renderPublic,
} from "./http/public";
import { type LoadedTheme, loadTheme, THEME_SLUG_PATTERN } from "./http/theme-loader";
import { createMcpHandler } from "./mcp/http";
import { serveAttachment } from "./media/attachments";
import { type AppServices, dispatch, parseError, type RpcRegistry, readCookie } from "./rpc/core";
import { clientIp } from "./security/rate-limit";
import { createUploadHandler, defaultUploadsRoot } from "./upload/http";

/** Largest accepted JSON-RPC body. */
export const MAX_RPC_BYTES = 1024 * 1024;
/** RPC calls allowed per IP per minute. */
export const RPC_RATE = { limit: 300, windowMs: 60_000 };
/** `Retry-After` sent with maintenance responses, in seconds. */
export const MAINTENANCE_RETRY_AFTER = 600;

/** Escapes text for an XML document (`<loc>` values in the sitemap). */
function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Builds the public sitemap: the home page, one locale home per enabled locale,
 * the taxonomy listings, and every publicly visible page. Module-gated listings only
 * appear while their module is enabled.
 * @param pub - public request carrying the database, settings and modules.
 * @returns the sitemap XML document.
 */
async function sitemapXml(pub: PublicRequest): Promise<string> {
  const origin = new URL(pub.site.siteUrl).origin;
  const pages = await listPublic(pub.db, "page", 100);
  const paths = [
    "/",
    ...enabledLocalesFor(pub.theme, pub.site).map((locale) => `/${locale}/`),
    `/${pub.site.categoryBase}/stories`,
    "/announcements",
    ...(pub.modules.events ? ["/events"] : []),
    ...(pub.modules.agenda ? ["/agenda"] : []),
    ...(pub.modules.careers ? [`/${pub.site.categoryBase}/careers`] : []),
    ...pages.items.map((page) => `/page/${page.slug}`),
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...paths.map((path) => `  <url><loc>${escapeXml(`${origin}${path}`)}</loc></url>`),
    "</urlset>",
    "",
  ].join("\n");
}

/** Minimal view of `Bun.Server` used for the peer address. */
export interface PeerInfo {
  requestIP(req: Request): { address: string } | null;
}

/** Builds the security headers for a response; `nonce` authorizes the theme's inline scripts. */
export function securityHeaders(nonce: string, https: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    "content-security-policy": [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join("; "),
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=(self), payment=()",
    "cross-origin-opener-policy": "same-origin",
  };
  if (https) {
    headers["strict-transport-security"] = "max-age=31536000; includeSubDomains";
  }
  return headers;
}

/**
 * Creates the `fetch` handler for `Bun.serve`.
 * @param registry - JSON-RPC methods exposed at `/api/rpc`.
 */
export function createApp(services: AppServices, registry: RpcRegistry) {
  const { db, config, settings, limiter } = services;
  const themes = new Map<string, Promise<LoadedTheme>>();
  const uploadsRoot = defaultUploadsRoot(config.databaseUrl);
  const uploadHandler = createUploadHandler({ ...services, uploadsRoot });

  async function theme(slug: string): Promise<LoadedTheme> {
    let loaded = themes.get(slug);
    if (!loaded || config.env === "development") {
      loaded = loadTheme(config.themesDir, slug, config.buildId);
      themes.set(slug, loaded);
      loaded.catch(() => themes.delete(slug));
    }
    try {
      return await loaded;
    } catch (error) {
      if (slug === "default") {
        throw error;
      }
      console.error(
        JSON.stringify({
          level: "error",
          msg: "theme failed to load, using default",
          slug,
          error: String(error),
        }),
      );
      return theme("default");
    }
  }

  async function serveAsset(pathname: string): Promise<Response | null> {
    const [, , , slug, ...rest] = pathname.split("/");
    if (!slug || !THEME_SLUG_PATTERN.test(slug) || rest.length === 0) {
      return null;
    }
    const base = join(config.themesDir, slug, "assets");
    const target = normalize(join(base, ...rest.map(decodeURIComponent)));
    if (!target.startsWith(`${base}/`)) {
      return null;
    }
    const file = Bun.file(target);
    if (!(await file.exists())) {
      return null;
    }
    return new Response(file, { headers: { "cache-control": "public, max-age=31536000, immutable" } });
  }

  /**
   * Handles one JSON-RPC request.
   * @param site - settings resolved for this request (see {@link resolveSiteForRequest});
   *   the origin check compares against its URL, so an unconfigured site
   *   accepts the request's own origin.
   */
  async function handleRpc(
    req: Request,
    ip: string | null,
    correlationId: string,
    site: Settings,
  ): Promise<Response> {
    const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
      Response.json(body, { status, headers: { "cache-control": "no-store", ...extra } });
    if (req.method !== "POST") {
      return json(parseError(), 405, { allow: "POST" });
    }
    const origin = req.headers.get("origin");
    if (origin && origin !== new URL(site.siteUrl).origin && origin !== new URL(req.url).origin) {
      return json({ error: "Cross-origin request rejected" }, 403);
    }
    if (!req.headers.get("content-type")?.startsWith("application/json")) {
      return json({ error: "Content-Type must be application/json" }, 415);
    }
    const rate = limiter.hit(`rpc:${ip ?? "unknown"}`, RPC_RATE.limit, RPC_RATE.windowMs);
    if (!rate.allowed) {
      return json({ error: "Too many requests" }, 429, { "retry-after": String(rate.retryAfter) });
    }
    if (Number(req.headers.get("content-length") ?? 0) > MAX_RPC_BYTES) {
      return json({ error: "Payload too large" }, 413);
    }
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength > MAX_RPC_BYTES) {
      return json({ error: "Payload too large" }, 413);
    }
    const text = new TextDecoder().decode(bytes);
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return json(parseError());
    }
    const cookies: string[] = [];
    const result = await dispatch(registry, payload, { ...services, req, ip, correlationId, site, cookies });
    const headers = new Headers({ "cache-control": "no-store", "x-correlation-id": correlationId });
    for (const cookie of cookies) {
      headers.append("set-cookie", cookie);
    }
    if (result === null) {
      return new Response(null, { status: 204, headers });
    }
    headers.set("content-type", "application/json");
    return new Response(JSON.stringify(result), { status: 200, headers });
  }

  return async function fetch(req: Request, server?: PeerInfo): Promise<Response> {
    const correlationId = Bun.randomUUIDv7().replaceAll("-", "").slice(-20);
    const url = new URL(req.url);
    const ip = clientIp(req, server?.requestIP(req)?.address ?? null, config.trustProxy);
    if (url.pathname === "/healthz") {
      return Response.json({ ok: true, build: config.buildId });
    }
    if (url.pathname === "/favicon.ico") {
      return new Response(null, { status: 204, headers: { "cache-control": "public, max-age=86400" } });
    }

    const storedSite = await settings.get();
    // An unconfigured site URL means the site is global: the effective site
    // URL is the request's own origin, so there is no canonical host to
    // enforce and no redirect. Only an explicitly configured site URL pins
    // the site to one domain (with `force_redirect`).
    const site = resolveSiteForRequest(storedSite, req, config.trustProxy);
    const canonical = new URL(site.siteUrl);
    if (
      storedSite.hostMode === "force_redirect" &&
      isSiteUrlConfigured(storedSite.siteUrl) &&
      url.host !== canonical.host
    ) {
      return new Response(null, {
        status: 308,
        headers: { location: `${canonical.origin}${url.pathname}${url.search}` },
      });
    }

    const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
    const headers = securityHeaders(nonce, canonical.protocol === "https:");
    const withHeaders = (res: Response) => {
      for (const [k, v] of Object.entries(headers)) {
        if (!res.headers.has(k)) {
          res.headers.set(k, v);
        }
      }
      res.headers.set("x-correlation-id", correlationId);
      return res;
    };

    let pub: PublicRequest | null = null;
    try {
      if (url.pathname === "/api/rpc") {
        return withHeaders(await handleRpc(req, ip, correlationId, site));
      }
      if (url.pathname === "/api/forum/stream") {
        // Live forum notifications (SSE). The handler owns auth (dual-scope
        // session, `forum:read` grant) and the module gate; the hub instance
        // is shared with the `forum.*` RPC publishers below.
        const streamHandler = createForumStreamHandler(services);
        const res = await streamHandler(req);
        if (res) {
          return withHeaders(res);
        }
      }
      if (url.pathname.startsWith("/api/upload/")) {
        const res = await uploadHandler(req);
        if (res) {
          return withHeaders(res);
        }
      }
      if (url.pathname === "/api/mcp") {
        // MCP tools bound to internal RPC run through the normal dispatcher, so
        // module gates, grants and CSRF/session rules apply exactly as for
        // `/api/rpc`. The MCP Bearer <redacted> authenticates the tool call itself;
        // staff RPC methods therefore stay unreachable without a users session,
        // while public methods work. No session is created here.
        const cookies: string[] = [];
        const dispatchRpc = async (methodName: string, params: Record<string, unknown>): Promise<unknown> => {
          const out = (await dispatch(
            registry,
            { jsonrpc: "2.0", id: 1, method: methodName, params },
            { ...services, req, ip, correlationId, site, cookies },
          )) as { result?: unknown; error?: { message?: string } } | null;
          if (!out || "error" in out) {
            throw new Error(out?.error?.message ?? `RPC call failed: ${methodName}`);
          }
          return out.result;
        };
        const mcpHandler = createMcpHandler({ ...services, dispatchRpc });
        const res = await mcpHandler(req);
        if (res) {
          return withHeaders(res);
        }
      }
      if (url.pathname.startsWith("/attachments/")) {
        // OAuth has no separate HTTP route by design: the authorization server
        // is exposed as `oauth.authorize` / `oauth.token` / `oauth.revoke` RPC
        // methods, so it shares the RPC auth, rate-limit and audit pipeline.
        return withHeaders(
          await serveAttachment(
            db,
            uploadsRoot,
            config.appSecret,
            url.pathname.slice("/attachments/".length),
            url.searchParams,
          ),
        );
      }
      if (url.pathname.startsWith("/assets/themes/")) {
        return withHeaders((await serveAsset(url.pathname)) ?? new Response("Not found", { status: 404 }));
      }
      if (url.pathname.startsWith("/client/")) {
        // Built client bundle (`bun src/client/build.ts` -> `dist/client`, gitignored).
        const base = join(process.cwd(), "dist", "client");
        const target = normalize(
          join(base, ...url.pathname.slice("/client/".length).split("/").map(decodeURIComponent)),
        );
        if (!target.startsWith(`${base}/`)) {
          return withHeaders(new Response("Not found", { status: 404 }));
        }
        const file = Bun.file(target);
        if (!(await file.exists())) {
          return withHeaders(new Response("Not found", { status: 404 }));
        }
        return withHeaders(
          new Response(file, { headers: { "cache-control": "public, max-age=31536000, immutable" } }),
        );
      }
      if (
        // `/login` is the staff sign-in page (scope `users`); `/portal/login`
        // is its member counterpart (scope `members`, matched below).
        url.pathname === "/login" ||
        url.pathname === "/portal" ||
        url.pathname.startsWith("/portal/") ||
        url.pathname === `/${site.panelSlug}` ||
        url.pathname.startsWith(`/${site.panelSlug}/`)
      ) {
        // Production panel / portal shell (SSR via `src/client/ssr.tsx`); the
        // client itself hydrates from `/client/main.js` and talks JSON-RPC.
        const userSession = await findSession(db, "users", readCookie(req, SESSION_COOKIE.users));
        const memberSession = userSession
          ? null
          : await findSession(db, "members", readCookie(req, SESSION_COOKIE.members));
        const bootstrap: ClientBootstrap = {
          panelSlug: site.panelSlug,
          scope: userSession ? "users" : memberSession ? "members" : null,
          defaultLocale: site.defaultLocale,
          defaultTimezone: site.defaultTimezone,
          siteName: site.siteName,
        };
        return withHeaders(
          new Response(renderClientShell(bootstrap), {
            headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" },
          }),
        );
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        return withHeaders(
          new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } }),
        );
      }

      const cookieHeader = req.headers.get("cookie") ?? undefined;
      const acceptLanguage = req.headers.get("accept-language") ?? undefined;
      pub = {
        db,
        site,
        modules: await settings.modules(),
        theme: await theme(site.activeTheme),
        url,
        nonce,
        // Optional fields are omitted (not `undefined`) under `exactOptionalPropertyTypes`.
        ...(cookieHeader !== undefined ? { cookieHeader } : {}),
        ...(acceptLanguage !== undefined ? { acceptLanguage } : {}),
      };
      const html = (
        page: { status: number; html: string; redirect?: string },
        extra: Record<string, string> = {},
      ) => {
        // Retired `/archive/*` URLs come back as 301s from `renderPublic`;
        // the `Location` is absolutized against the request URL.
        if (page.redirect) {
          return withHeaders(
            new Response(null, {
              status: 301,
              headers: { location: new URL(page.redirect, url).toString(), ...extra },
            }),
          );
        }
        return withHeaders(
          new Response(page.html, {
            status: page.status,
            headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", ...extra },
          }),
        );
      };
      if (site.maintenanceMode && !(await findSession(db, "users", readCookie(req, SESSION_COOKIE.users)))) {
        return html(maintenancePage(pub, MAINTENANCE_RETRY_AFTER), {
          "retry-after": String(MAINTENANCE_RETRY_AFTER),
        });
      }
      // Non-HTML public feeds, served before the theme fallback: a sitemap for
      // crawlers, robots pointing at it, and the public agenda as an `.ics`
      // feed (the agenda page already links `/agenda.ics`).
      if (url.pathname === "/sitemap.xml") {
        return withHeaders(
          new Response(await sitemapXml(pub), {
            headers: {
              "content-type": "application/xml; charset=utf-8",
              "cache-control": "public, max-age=3600",
            },
          }),
        );
      }
      if (url.pathname === "/robots.txt") {
        return withHeaders(
          new Response(`User-agent: *\nAllow: /\nSitemap: ${new URL(site.siteUrl).origin}/sitemap.xml\n`, {
            headers: {
              "content-type": "text/plain; charset=utf-8",
              "cache-control": "public, max-age=3600",
            },
          }),
        );
      }
      if (url.pathname === "/agenda.ics" && pub.modules.agenda) {
        const timeZone = site.defaultTimezone;
        const items = await upcomingAgendas(db, { visibility: "public", limit: 100, timeZone });
        return withHeaders(
          new Response(
            toIcs(items, {
              timeZone,
              uidDomain: new URL(site.siteUrl).hostname,
              calendarName: site.siteName,
            }),
            {
              headers: {
                "content-type": "text/calendar; charset=utf-8",
                "cache-control": "public, max-age=3600",
              },
            },
          ),
        );
      }
      return html(await renderPublic(pub));
    } catch (error) {
      console.error(
        JSON.stringify({ level: "error", correlationId, path: url.pathname, error: String(error) }),
      );
      if (pub) {
        try {
          const page = errorPage(pub, correlationId);
          return withHeaders(
            new Response(page.html, { status: 500, headers: { "content-type": "text/html; charset=utf-8" } }),
          );
        } catch {}
      }
      return withHeaders(new Response(`Internal error (${correlationId})`, { status: 500 }));
    }
  };
}
