/**
 * Superadmin-governed settings and runtime modules: the typed contract shared by the server
 * (persisted in the `settings` / `modules` tables) and the dashboard client.
 */
import {
  type ColorScheme,
  type ThemePolicy,
  validateArgon2id,
  validatePanelSlug,
  validateTaxonomyBase,
} from "./policy";
import { isValidTimezone } from "./timezones";

/** Runtime-toggleable feature modules (`modules.module_key`). */
export const MODULE_KEYS = [
  "ai-mcp",
  "forum",
  "agenda",
  "events",
  "certificates",
  "support",
  "commerce",
  "careers",
  "campaigns",
] as const;

/** Key of a runtime-toggleable module. */
export type ModuleKey = (typeof MODULE_KEYS)[number];

/** Narrows a string to a {@link ModuleKey}. */
export const isModuleKey = (key: string): key is ModuleKey =>
  (MODULE_KEYS as readonly string[]).includes(key);

/** Public navigation entry rendered by the theme header. */
export interface NavigationItem {
  label: string;
  url: string;
}

/** Superadmin-governed settings. Persisted one row per key in `settings` (snake_case keys, JSON values). */
export interface Settings {
  siteName: string;
  siteShortName: string;
  siteTagline: string;
  /**
   * Public URL of the site logo image: a media-library URL (`/attachments/…`),
   * a theme asset (`/assets/themes/…`), or an absolute `http(s)` URL. Empty
   * means no logo — the theme renders the text brand-mark instead.
   */
  siteLogoUrl: string;
  /** Legacy language tag; {@link Settings.defaultLocale} is canonical for routing and rendering. */
  siteLanguage: string;
  /** Institutional default timezone (IANA), for example `Asia/Jakarta`. */
  defaultTimezone: string;
  /** Canonical default locale (ISO 639-1), for example `id`. */
  defaultLocale: string;
  /** Locales offered to visitors (ISO 639-1); must include {@link Settings.defaultLocale}. */
  enabledLocales: string[];
  /** How the locale is selected from the URL / cookie / headers. */
  localeRoutingMode: "prefix_optional" | "cookie_header";
  /**
   * Canonical site origin, for example `https://alumni.example.ac.id`.
   * Empty means the site is global (domain-agnostic): it serves on whatever
   * domain a request arrives on, with no canonical host. See
   * {@link isSiteUrlConfigured}.
   */
  siteUrl: string;
  hostMode: "force_redirect" | "allow_any";
  panelSlug: string;
  themePolicy: ThemePolicy;
  defaultTheme: ColorScheme;
  allowUserRegistration: boolean;
  allowMemberRegistration: boolean;
  defaultRegistrationStatus: "pending" | "active";
  allowPasswordReset: boolean;
  passkeyRecovery: boolean;
  maintenanceMode: boolean;
  chunkSizeKb: number;
  maxFileSizeMb: number;
  argonMemoryKib: number;
  argonParallelism: number;
  activeTheme: string;
  /**
   * WordPress-style permalink base for kind listings: `/<categoryBase>/stories`
   * and `/<categoryBase>/careers`, plus `/<categoryBase>/<slug>` for rows in
   * the `terms` table with `taxonomy = 'category'`. Defaults to `category`.
   */
  categoryBase: string;
  /**
   * WordPress-style permalink base for content tags: `/<tagBase>/<slug>` lists
   * articles linked to the `terms` row with `taxonomy = 'tag'` and that slug.
   * Defaults to `tag`.
   */
  tagBase: string;
  publicNavigation: NavigationItem[];
}

/** Values used when a setting has never been saved. */
export const DEFAULT_SETTINGS: Settings = {
  siteName: "Alumni Grad",
  siteShortName: "OG",
  siteTagline: "Connecting 48,000 alumni across 62 countries",
  // Bundled owl logo (theme asset); an admin replaces it with a media-library
  // URL via `setting.update`, or clears it to render the text brand-mark.
  siteLogoUrl: "/assets/themes/default/img/logo.svg",
  siteLanguage: "en",
  defaultTimezone: "Asia/Jakarta",
  defaultLocale: "id",
  enabledLocales: ["id", "en"],
  localeRoutingMode: "prefix_optional",
  // Empty means the site is global (domain-agnostic): it serves on whatever
  // domain a request arrives on, with no canonical host. An admin sets this
  // to pin the site to one domain (see `isSiteUrlConfigured`).
  siteUrl: "",
  hostMode: "force_redirect",
  panelSlug: "dashboard",
  themePolicy: "all_enabled",
  defaultTheme: "system",
  allowUserRegistration: false,
  allowMemberRegistration: true,
  defaultRegistrationStatus: "pending",
  allowPasswordReset: true,
  passkeyRecovery: true,
  maintenanceMode: false,
  chunkSizeKb: 2048,
  maxFileSizeMb: 64,
  argonMemoryKib: 20480,
  argonParallelism: 2,
  activeTheme: "default",
  categoryBase: "category",
  tagBase: "tag",
  publicNavigation: [
    { label: "Stories", url: "/category/stories" },
    { label: "Announcements", url: "/announcements" },
    { label: "Events", url: "/events" },
    { label: "Agenda", url: "/agenda" },
    { label: "About", url: "/page/about-the-alumni-association" },
  ],
};

/** Every module is enabled on a fresh install. */
export const DEFAULT_MODULES: Record<ModuleKey, boolean> = Object.fromEntries(
  MODULE_KEYS.map((k) => [k, true]),
) as Record<ModuleKey, boolean>;

/** Converts a settings property name to its `settings.setting_key` (`siteUrl` → `site_url`). */
export const settingKey = (name: keyof Settings): string =>
  name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Settings property names, in declaration order. */
export const SETTING_NAMES = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

const text = (max: number) => (v: unknown) =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max ? null : `Must be 1–${max} characters.`;
const oneOf =
  (...allowed: string[]) =>
  (v: unknown) =>
    typeof v === "string" && allowed.includes(v) ? null : `Must be one of: ${allowed.join(", ")}.`;
const flag = (v: unknown) => (typeof v === "boolean" ? null : "Must be true or false.");
const intRange = (min: number, max: number) => (v: unknown) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max
    ? null
    : `Must be an integer between ${min} and ${max}.`;

/**
 * Validates a site URL: absolute `http(s)` origin with optional port and no path, query or credentials.
 * An empty string is valid and means the site is global (domain-agnostic).
 * @returns an error message, or `null` when valid.
 */
export function validateSiteUrl(value: unknown): string | null {
  if (typeof value !== "string") {
    return "Must be a URL.";
  }
  if (value === "") {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Must be an absolute URL such as https://alumni.example.ac.id.";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return "Only http and https are supported.";
  }
  if (url.username || url.password) {
    return "Credentials are not allowed in the site URL.";
  }
  if (url.pathname !== "/" || url.search || url.hash || value.endsWith("/")) {
    return "Use the origin only, without a trailing slash or path.";
  }
  return null;
}

/**
 * Validates the site logo URL: empty (no logo — the theme renders the text
 * brand-mark), a site-relative path (a `/attachments/…` media URL or an
 * `/assets/themes/…` theme asset), or an absolute `http(s)` URL.
 * @returns an error message, or `null` when valid.
 */
export function validateSiteLogoUrl(value: unknown): string | null {
  if (typeof value !== "string") {
    return "Must be a URL or path.";
  }
  if (value === "") {
    return null;
  }
  if (value.startsWith("/") && !value.startsWith("//") && value.length <= 500) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Must be a site-relative path or an absolute URL such as https://example.org/logo.svg.";
  }
  return url.protocol === "https:" || url.protocol === "http:" ? null : "Only http and https are supported.";
}

/**
 * Whether the site URL has been explicitly configured by an admin. An empty
 * (or blank) site URL means the site is global: it serves on whatever domain
 * a request arrives on, with no canonical host and no redirect.
 * @param siteUrl - stored `Settings.siteUrl` value.
 */
export function isSiteUrlConfigured(siteUrl: string): boolean {
  return siteUrl.trim().length > 0;
}

/**
 * Resolves the site URL that applies to one request. When an admin has
 * explicitly configured a site URL it is returned unchanged. Otherwise the
 * origin is derived from the request itself (host from the request URL,
 * protocol from `x-forwarded-proto` when behind a trusted proxy, else the
 * request URL's protocol), so the site serves on any domain without being
 * pinned to one deployment's host.
 * @param site - effective settings for the request.
 * @param req - incoming request.
 * @param trustProxy - number of trusted reverse proxies (`Config.trustProxy`);
 *   `x-forwarded-proto` is honoured only when this is greater than 0.
 * @returns a bare origin, for example `https://alumnigrad.vercel.app`.
 */
export function resolveSiteUrl(site: Settings, req: Request, trustProxy: number): string {
  if (isSiteUrlConfigured(site.siteUrl)) {
    return site.siteUrl;
  }
  const url = new URL(req.url);
  const forwarded =
    trustProxy > 0 ? req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() : undefined;
  const protocol = forwarded === "http" || forwarded === "https" ? forwarded : url.protocol.replace(":", "");
  return `${protocol}://${url.host}`;
}

/**
 * Returns the settings that apply to one request: identical to the stored
 * settings, except an unconfigured site URL is replaced by the request's own
 * origin (see {@link resolveSiteUrl}). Callers must use the returned object
 * for every per-request use of `siteUrl` — canonical links, the RPC/stream
 * origin checks, cookie `Secure`, WebAuthn origin/`rpId` and certificate
 * URLs — so an unconfigured site never sees an empty URL.
 * @param site - stored settings.
 * @param req - incoming request.
 * @param trustProxy - number of trusted reverse proxies (`Config.trustProxy`).
 */
export function resolveSiteForRequest(site: Settings, req: Request, trustProxy: number): Settings {
  return isSiteUrlConfigured(site.siteUrl)
    ? site
    : { ...site, siteUrl: resolveSiteUrl(site, req, trustProxy) };
}

const navigation = (v: unknown) => {
  if (!Array.isArray(v) || v.length > 12) {
    return "Must be a list of at most 12 links.";
  }
  for (const item of v) {
    const ok =
      typeof item === "object" &&
      item !== null &&
      typeof item.label === "string" &&
      item.label.length > 0 &&
      item.label.length <= 40 &&
      typeof item.url === "string" &&
      /^\/(?!\/)[\w\-./?=&%#]*$/.test(item.url);
    if (!ok) {
      return "Each link needs a label (≤ 40 chars) and a site-relative URL starting with /.";
    }
  }
  return null;
};

/** Per-setting validators; each returns an error message or `null`. */
export const SETTING_VALIDATORS: { [K in keyof Settings]: (value: unknown) => string | null } = {
  siteName: text(160),
  siteShortName: text(16),
  siteTagline: text(240),
  siteLogoUrl: validateSiteLogoUrl,
  siteLanguage: (v) =>
    typeof v === "string" && /^[a-z]{2,3}(-[A-Z]{2})?$/.test(v)
      ? null
      : "Must be a language tag like en or id.",
  defaultTimezone: (v) =>
    typeof v === "string" && isValidTimezone(v)
      ? null
      : "Must be a valid IANA timezone such as Asia/Jakarta.",
  defaultLocale: (v) =>
    typeof v === "string" && /^[a-z]{2,3}$/.test(v) ? null : "Must be an ISO 639-1 locale such as id or en.",
  enabledLocales: (v) => {
    if (!Array.isArray(v) || v.length === 0) {
      return "Must list at least one locale.";
    }
    for (const locale of v) {
      if (typeof locale !== "string" || !/^[a-z]{2,3}$/.test(locale)) {
        return "Each locale must be an ISO 639-1 code such as id or en.";
      }
    }
    if (new Set(v).size !== v.length) {
      return "Locales must not repeat.";
    }
    return null;
  },
  localeRoutingMode: oneOf("prefix_optional", "cookie_header"),
  siteUrl: validateSiteUrl,
  hostMode: oneOf("force_redirect", "allow_any"),
  panelSlug: (v) => (typeof v === "string" ? validatePanelSlug(v) : "Must be a slug."),
  themePolicy: oneOf("all_enabled", "dark_only", "light_only"),
  defaultTheme: oneOf("dark", "light", "system"),
  allowUserRegistration: flag,
  allowMemberRegistration: flag,
  defaultRegistrationStatus: oneOf("pending", "active"),
  allowPasswordReset: flag,
  passkeyRecovery: flag,
  maintenanceMode: flag,
  chunkSizeKb: intRange(256, 65536),
  maxFileSizeMb: intRange(1, 4096),
  argonMemoryKib: (v) => (typeof v === "number" ? validateArgon2id(v, 1) : "Must be a number."),
  argonParallelism: (v) => (typeof v === "number" ? validateArgon2id(8192, v) : "Must be a number."),
  activeTheme: (v) =>
    typeof v === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) ? null : "Must be a theme slug.",
  categoryBase: (v) => (typeof v === "string" ? validateTaxonomyBase(v) : "Must be a slug."),
  tagBase: (v) => (typeof v === "string" ? validateTaxonomyBase(v) : "Must be a slug."),
  publicNavigation: navigation,
};

/**
 * Checks that the enabled locales include the default locale. Per-field validators cannot
 * see other fields, so this runs in {@link validateSettingsPatch} when a patch changes both
 * values; when a patch changes only one of them, the server must check the merged settings
 * with this helper before saving.
 * @param defaultLocale - canonical default locale, for example `id`.
 * @param enabledLocales - locales offered to visitors.
 * @returns an error message, or `null` when the default locale is included.
 */
export function validateEnabledLocalesIncludesDefault(
  defaultLocale: string,
  enabledLocales: readonly unknown[],
): string | null {
  return enabledLocales.includes(defaultLocale)
    ? null
    : `enabledLocales must include the default locale "${defaultLocale}".`;
}

/**
 * Checks that two taxonomy bases do not collide with each other or with the
 * panel slug: equal bases would make `/category/<slug>` and `/tag/<slug>`
 * ambiguous, and a base equal to the panel slug would shadow the dashboard.
 * Per-field validators cannot see other fields, so this runs on the merged
 * settings in `setting.update` (and in {@link validateSettingsPatch} when a
 * patch changes both bases at once).
 * @returns an error message, or `null` when the bases are usable together.
 */
export function validateTaxonomyBasePair(
  categoryBase: string,
  tagBase: string,
  panelSlug: string,
): string | null {
  if (categoryBase === tagBase) {
    return "Category base and tag base must be different.";
  }
  if (categoryBase === panelSlug || tagBase === panelSlug) {
    return "Taxonomy bases must differ from the panel slug.";
  }
  return null;
}

/** Result of {@link validateSettingsPatch}. */
export interface SettingsPatchResult {
  patch: Partial<Settings>;
  errors: Partial<Record<keyof Settings | "_", string>>;
}

/**
 * Validates an untrusted settings patch. Unknown keys are rejected rather than ignored.
 * @returns the accepted patch and per-field errors (empty when valid).
 */
export function validateSettingsPatch(input: unknown): SettingsPatchResult {
  const errors: SettingsPatchResult["errors"] = {};
  const patch: Record<string, unknown> = {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { patch: {}, errors: { _: "Settings patch must be an object." } };
  }
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(SETTING_VALIDATORS, key)) {
      errors._ = `Unknown setting "${key}".`;
      continue;
    }
    const name = key as keyof Settings;
    const error = SETTING_VALIDATORS[name](value);
    if (error) {
      errors[name] = error;
    } else {
      patch[name] = value;
    }
  }
  const defaultLocale = patch.defaultLocale;
  const enabledLocales = patch.enabledLocales;
  if (typeof defaultLocale === "string" && Array.isArray(enabledLocales)) {
    const crossError = validateEnabledLocalesIncludesDefault(defaultLocale, enabledLocales);
    if (crossError) {
      errors.enabledLocales = crossError;
    }
  }
  if (typeof patch.categoryBase === "string" && typeof patch.tagBase === "string") {
    const pairError = validateTaxonomyBasePair(patch.categoryBase, patch.tagBase, "");
    if (pairError) {
      errors.categoryBase = pairError;
    }
  }
  return { patch: patch as Partial<Settings>, errors };
}

/** High-risk settings changes that require an explicit confirmation before saving. */
export type SettingsRisk = "site_url_change" | "host_mode_allow_any";

/**
 * Lists the high-risk changes a patch would make. The UI shows a confirmation modal for these
 * and the server rejects the update unless the confirmation flag is sent.
 */
export function settingsRisks(current: Settings, patch: Partial<Settings>): SettingsRisk[] {
  const risks: SettingsRisk[] = [];
  if (patch.siteUrl !== undefined && patch.siteUrl !== current.siteUrl) {
    risks.push("site_url_change");
  }
  if (patch.hostMode === "allow_any" && current.hostMode !== "allow_any") {
    risks.push("host_mode_allow_any");
  }
  return risks;
}
