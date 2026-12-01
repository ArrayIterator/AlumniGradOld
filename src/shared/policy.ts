/**
 * Pure governance rules shared by the server, the mockup UI and the test suite.
 * Every rule here is enforced server-side; clients use the same functions for instant feedback.
 */

/** User-selectable color scheme. */
export type ColorScheme = "light" | "dark" | "system";
/** Administrator color-scheme policy. */
export type ThemePolicy = "all_enabled" | "dark_only" | "light_only";

/**
 * Resolves the effective scheme: admin policy wins, then the user's choice, then the site default.
 * @param prefersDark - result of `prefers-color-scheme: dark` when the choice is `system`.
 */
export function resolveSchemePolicy(
  policy: ThemePolicy,
  user: ColorScheme,
  fallback: ColorScheme,
  prefersDark: boolean,
): "dark" | "light" {
  if (policy === "dark_only") {
    return "dark";
  }
  if (policy === "light_only") {
    return "light";
  }
  const pick = user === "system" ? fallback : user;
  if (pick === "system") {
    return prefersDark ? "dark" : "light";
  }
  return pick;
}

/** Slug rule for the custom panel base path. */
export const PANEL_SLUG_PATTERN = /^(?=.{3,32}$)[a-z0-9]+(-[a-z0-9]+)*$/;

/** System route prefixes that can never be used as the panel slug. */
export const RESERVED_SLUGS: readonly string[] = [
  "api",
  "oauth",
  "portal",
  "attachments",
  "assets",
  "login",
  "logout",
  "register",
  "forgot",
  "search",
  "post",
  "page",
  "announcements",
  "archive",
  "events",
  "agenda",
  "verify",
  "feed",
  "sitemap",
  "robots",
  "well-known",
  "static",
  "dist",
  "screens",
  "maintenance",
  "error",
];

/**
 * Validates a proposed panel slug.
 * @returns an error message, or `null` when valid.
 */
export function validatePanelSlug(slug: string): string | null {
  if (!PANEL_SLUG_PATTERN.test(slug)) {
    return "3–32 chars: lowercase letters, digits and single hyphens (no leading/trailing hyphen).";
  }
  if (RESERVED_SLUGS.includes(slug)) {
    return `"${slug}" is a reserved system route.`;
  }
  return null;
}

/** Slug rule for a WordPress-style taxonomy base (`category`, `tag`, or a custom base). */
export const TAXONOMY_BASE_PATTERN = /^(?=.{2,32}$)[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * First URL segments a taxonomy base can never use: every existing public
 * route, the retired `archive` base (kept unambiguous for its 301 redirects),
 * the default panel slug, and the enabled locale codes (`id`/`en` would be
 * stripped as locale prefixes before routing ever sees them).
 */
export const TAXONOMY_BASE_RESERVED: readonly string[] = [
  "api",
  "oauth",
  "portal",
  "attachments",
  "assets",
  "client",
  "login",
  "logout",
  "register",
  "forgot",
  "search",
  "post",
  "page",
  "announcements",
  "events",
  "agenda",
  "archive",
  "feed",
  "sitemap",
  "robots",
  "well-known",
  "static",
  "dist",
  "screens",
  "maintenance",
  "error",
  "verify",
  "dashboard",
  "id",
  "en",
];

/**
 * Validates a proposed taxonomy base slug.
 * @returns an error message, or `null` when valid.
 */
export function validateTaxonomyBase(slug: string): string | null {
  if (!TAXONOMY_BASE_PATTERN.test(slug)) {
    return "2–32 chars: lowercase letters, digits and single hyphens (no leading/trailing hyphen).";
  }
  if (TAXONOMY_BASE_RESERVED.includes(slug)) {
    return `"${slug}" is a reserved system route.`;
  }
  return null;
}

/** Argon2id defaults and floors (memory in KiB). */
export const ARGON2ID_POLICY = {
  defaultMemoryKib: 20480,
  defaultParallelism: 2,
  minMemoryKib: 8192,
  minParallelism: 1,
} as const;

/**
 * Validates Argon2id cost parameters against the minimum policy.
 * @returns an error message, or `null` when acceptable.
 */
export function validateArgon2id(memoryKib: number, parallelism: number): string | null {
  if (!Number.isInteger(memoryKib) || memoryKib < ARGON2ID_POLICY.minMemoryKib) {
    return `Memory must be an integer ≥ ${ARGON2ID_POLICY.minMemoryKib} KiB.`;
  }
  if (!Number.isInteger(parallelism) || parallelism < ARGON2ID_POLICY.minParallelism) {
    return `Parallelism must be an integer ≥ ${ARGON2ID_POLICY.minParallelism}.`;
  }
  return null;
}

/** Strict dot-namespaced RPC method, e.g. `article.save`, `event.checkin`. */
export const RPC_METHOD_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;

/** Returns true when `method` is a valid RPC method name. */
export const isRpcMethod = (method: string): boolean => RPC_METHOD_PATTERN.test(method);

/**
 * Conservative check that an MCP SQL binding is a single read-only SELECT.
 * The server additionally runs it on a read-only connection with bound parameters.
 */
export function isReadOnlySelect(sql: string): boolean {
  const body = sql
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ")
    .trim()
    .replace(/;\s*$/, "");
  if (!/^(select|with)\b/i.test(body) || body.includes(";")) {
    return false;
  }
  return !/\b(insert|update|delete|merge|drop|alter|create|truncate|grant|revoke|replace|attach|pragma|into)\b/i.test(
    body,
  );
}
