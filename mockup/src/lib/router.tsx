import { type AnchorHTMLAttributes, type MouseEvent, useSyncExternalStore } from "react";

/** Parsed hash location used by the mockup router. */
export interface Route {
  path: string;
  query: URLSearchParams;
}

function read(): Route {
  const raw = window.location.hash.replace(/^#/, "") || "/";
  const [path = "/", search = ""] = raw.split("?");
  return { path: path.length > 1 ? path.replace(/\/+$/, "") : "/", query: new URLSearchParams(search) };
}

let current: Route = typeof window === "undefined" ? { path: "/", query: new URLSearchParams() } : read();
const listeners = new Set<() => void>();

if (typeof window !== "undefined") {
  window.addEventListener("hashchange", () => {
    current = read();
    for (const l of listeners) l();
    window.scrollTo({ top: 0 });
  });
}

/** Subscribes a component to hash route changes. */
export function useRoute(): Route {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

/** Navigates to an app path such as `/dashboard/articles?status=draft`. */
export function navigate(to: string): void {
  window.location.hash = to.startsWith("/") ? to : `/${to}`;
}

/**
 * Matches `path` against a pattern with `:param` segments.
 * @returns the captured params, or `null` when the pattern does not match.
 */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/").filter(Boolean);
  const s = path.split("/").filter(Boolean);
  if (p.length !== s.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    const seg = p[i] as string;
    const val = s[i] as string;
    if (seg.startsWith(":")) params[seg.slice(1)] = decodeURIComponent(val);
    else if (seg !== val) return null;
  }
  return params;
}

/** Anchor that routes through the hash router. */
export function Link({
  to,
  onClick,
  ...rest
}: { to: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  return (
    <a
      href={`#${to}`}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(e);
      }}
      {...rest}
    />
  );
}
