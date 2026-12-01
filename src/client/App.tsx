/**
 * Production client app: panel (`/<custom_panel_slug>`) and member portal
 * (`/portal`) shells over real path routing.
 *
 * The server renders this shell with `renderToString` (see `src/client/ssr.tsx`)
 * and the browser hydrates it; data itself always comes from `/api/rpc`, never
 * from markup. Anonymous visitors are pointed at the sign-in pages — the
 * panel and the portal are separate identity scopes and a member session can
 * never open the panel (enforced server-side in `src/server/rpc/core.ts`).
 */
import { useEffect, useState } from "react";
import { localeFlag } from "../shared/i18n";
import { LoginForm } from "./components/LoginForm";
import { signOut } from "./lib/auth";
import { formatDateTime } from "./lib/format";
import { translate } from "./lib/i18n";
import { loadSession } from "./lib/rpc";
import { useClientStore } from "./lib/store";
import type { ClientBootstrap } from "./types.d";

/** Panel sections available to internal users (mirrors `mockup/src/lib/panel-nav.ts`). */
export const PANEL_SECTIONS = [
  { path: "", label: "Overview" },
  { path: "/articles", label: "Articles" },
  { path: "/media", label: "Media library" },
  { path: "/users", label: "Users & alumni" },
  { path: "/members", label: "External members" },
  { path: "/events", label: "Events" },
  { path: "/support", label: "Support desk" },
  { path: "/commerce", label: "Commerce" },
  { path: "/settings", label: "Settings" },
] as const;

/** Localization sections (panel nav group "Localization", mirrors the mockup). */
export const LOCALIZATION_SECTIONS = [
  { path: "/translations", label: "Translations" },
  { path: "/timezone", label: "Timezone & ISO" },
] as const;

/** Locales offered by the language switcher (ISO 639-1, flag from `src/shared/i18n.ts`). */
export const CLIENT_LOCALES = ["id", "en"] as const;

/** Portal sections available to external members. */
export const PORTAL_SECTIONS = [
  { path: "", label: "Overview" },
  { path: "/events", label: "Events" },
  { path: "/tickets", label: "Ticket wallet" },
  { path: "/certificates", label: "Certificates" },
  { path: "/support", label: "Support" },
  { path: "/orders", label: "Orders" },
  { path: "/account", label: "Account & security" },
] as const;

/**
 * Splits a pathname into its area (`panel` | `portal` | `public`) and the
 * section path inside it.
 * @param pathname - request path, e.g. `/dashboard/articles`.
 * @param panelSlug - dynamic panel base path, e.g. `dashboard`.
 * @returns the area and the path relative to it.
 */
export function resolveClientRoute(
  pathname: string,
  panelSlug: string,
): { area: "panel" | "portal" | "public"; rel: string } {
  if (pathname === "/portal" || pathname.startsWith("/portal/")) {
    return { area: "portal", rel: pathname.slice("/portal".length) || "/" };
  }
  // Staff sign-in lives at `/login`, outside the panel slug: it belongs to
  // the panel area so it signs in with the `users` scope.
  if (pathname === "/login") {
    return { area: "panel", rel: "/login" };
  }
  const base = `/${panelSlug}`;
  if (pathname === base || pathname.startsWith(`${base}/`)) {
    return { area: "panel", rel: pathname.slice(base.length) || "/" };
  }
  return { area: "public", rel: pathname };
}

/** Props for {@link AuthGate}. */
export interface AuthGateProps {
  /** Area the visitor tried to open (`portal` for members, `panel` for staff). */
  area: "portal" | "panel";
  /** Dynamic panel base path, e.g. `dashboard`. */
  panelSlug: string;
}

/**
 * Unauthenticated gate: the sign-in form itself, scoped to the area. An
 * anonymous visitor on a sign-in page sees the form, never a link back to
 * the page they are already on.
 */
export function AuthGate({ area, panelSlug }: AuthGateProps) {
  const scope = area === "portal" ? "members" : "users";
  const homeHref = area === "portal" ? "/portal" : `/${panelSlug}`;
  return <LoginForm scope={scope} homeHref={homeHref} />;
}

/**
 * Production panel + portal client.
 * @param bootstrap - server-injected panel slug, scope, locale/timezone defaults and site name.
 * @param initialPathname - path to route for (tests only); defaults to the browser location.
 */
export function App({
  bootstrap,
  initialPathname,
}: {
  bootstrap: ClientBootstrap;
  initialPathname?: string;
}) {
  const account = useClientStore((s) => s.account);
  const csrfToken = useClientStore((s) => s.csrfToken);
  const ready = useClientStore((s) => s.ready);
  const settings = useClientStore((s) => s.settings);
  const locale = useClientStore((s) => s.locale);
  const setLocale = useClientStore((s) => s.setLocale);
  const setSession = useClientStore((s) => s.setSession);
  // `window` is absent during server-side rendering of the shell.
  const [pathname] = useState(
    () => initialPathname ?? (typeof window === "undefined" ? "/" : window.location.pathname),
  );
  const route = resolveClientRoute(pathname, bootstrap.panelSlug);
  const sections = route.area === "portal" ? PORTAL_SECTIONS : PANEL_SECTIONS;

  useEffect(() => {
    let cancelled = false;
    const scope = route.area === "portal" ? "members" : "users";
    void loadSession(scope)
      .then((session) => {
        if (cancelled) {
          return;
        }
        setSession(session?.account ?? null, session?.csrfToken ?? null);
      })
      .catch(() => {
        if (!cancelled) {
          setSession(null, null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [route.area, setSession]);

  if (!ready) {
    return (
      <main>
        <p>Loading {bootstrap.siteName}…</p>
      </main>
    );
  }
  if (account === null) {
    return <AuthGate area={route.area === "portal" ? "portal" : "panel"} panelSlug={bootstrap.panelSlug} />;
  }

  /** Revokes the session server-side, clears it locally, and returns to the area sign-in page. */
  const onSignOut = async (): Promise<void> => {
    if (account === null || csrfToken === null) {
      return;
    }
    try {
      await signOut(account.scope, csrfToken);
    } catch {
      // The session may already be gone server-side; still clear it locally.
    }
    setSession(null, null);
    if (typeof window !== "undefined") {
      window.location.assign(route.area === "portal" ? "/portal/login" : "/login");
    }
  };
  return (
    <div>
      <header>
        <a href={route.area === "portal" ? "/portal" : `/${bootstrap.panelSlug}`}>{settings.siteName}</a>
        <span>
          {account.displayName} ·{" "}
          {formatDateTime(new Date().toISOString(), { defaultTimezone: locale.timezone })}
        </span>
        <button type="button" onClick={() => void onSignOut()}>
          {translate(locale.locale, "Sign out")}
        </button>
        <nav aria-label="Language">
          {CLIENT_LOCALES.map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => setLocale({ locale: code })}
              aria-pressed={locale.locale === code}
            >
              <span aria-hidden>{localeFlag(code)}</span> {code}
            </button>
          ))}
        </nav>
      </header>
      <nav aria-label={route.area === "portal" ? "Portal" : "Panel"}>
        {sections.map((s) => (
          <a
            key={s.path}
            href={`${route.area === "portal" ? "/portal" : `/${bootstrap.panelSlug}`}${s.path}`}
            aria-current={route.rel === (s.path === "" ? "/" : s.path) ? "page" : undefined}
          >
            {s.label}
          </a>
        ))}
        {route.area === "panel" && (
          <>
            <span>Localization</span>
            {LOCALIZATION_SECTIONS.map((s) => (
              <a
                key={s.path}
                href={`/${bootstrap.panelSlug}${s.path}`}
                aria-current={route.rel === s.path ? "page" : undefined}
              >
                {s.label}
              </a>
            ))}
          </>
        )}
      </nav>
      <main>
        <h1>{sections.find((s) => (s.path === "" ? "/" : s.path) === route.rel)?.label ?? "AlumniGrad"}</h1>
        <p data-testid="client-route">
          {route.area} · {route.rel} · {account.scope}
        </p>
      </main>
    </div>
  );
}
