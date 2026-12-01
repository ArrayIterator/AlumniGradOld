/**
 * Superadmin-governed settings and runtime modules: the typed contract shared by the server
 * (persisted in the `settings` / `modules` tables) and the dashboard client.
 */
import { isLocale, validateLocales } from "./i18n";
import { type ColorScheme, type ThemePolicy, validateArgon2id, validatePanelSlug } from "./policy";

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

/** How a public request picks its locale (SKILL.md §3 Locale Routing Governance). */
export type LocaleRoutingMode = "default_only" | "cookie_header" | "prefix_optional";

/** Superadmin-governed settings. Persisted one row per key in `settings` (snake_case keys, JSON values). */
export interface Settings {
  siteName: string;
  siteShortName: string;
  siteTagline: string;
  siteLanguage: string;
  /** Locales offered by the locale switcher; always includes {@link Settings.siteLanguage}. */
  enabledLocales: string[];
  localeRoutingMode: LocaleRoutingMode;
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
  publicNavigation: NavigationItem[];
}

/** Values used when a setting has never been saved. */
export const DEFAULT_SETTINGS: Settings = {
  siteName: "Nusantara Institute of Technology",
  siteShortName: "NIT",
  siteTagline: "Connecting 48,000 alumni across 62 countries",
  siteLanguage: "en",
  enabledLocales: ["en", "id"],
  localeRoutingMode: "cookie_header",
  siteUrl: "https://alumni.nit.ac.id",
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
  publicNavigation: [
    { label: "Stories", url: "/archive/stories" },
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
 * @returns an error message, or `null` when valid.
 */
export function validateSiteUrl(value: unknown): string | null {
  if (typeof value !== "string") return "Must be a URL.";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Must be an absolute URL such as https://alumni.example.ac.id.";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "Only http and https are supported.";
  if (url.username || url.password) return "Credentials are not allowed in the site URL.";
  if (url.pathname !== "/" || url.search || url.hash || value.endsWith("/"))
    return "Use the origin only, without a trailing slash or path.";
  return null;
}

const navigation = (v: unknown) => {
  if (!Array.isArray(v) || v.length > 12) return "Must be a list of at most 12 links.";
  for (const item of v) {
    const ok =
      typeof item === "object" &&
      item !== null &&
      typeof item.label === "string" &&
      item.label.length > 0 &&
      item.label.length <= 40 &&
      typeof item.url === "string" &&
      /^\/(?!\/)[\w\-./?=&%#]*$/.test(item.url);
    if (!ok) return "Each link needs a label (≤ 40 chars) and a site-relative URL starting with /.";
  }
  return null;
};

/** Per-setting validators; each returns an error message or `null`. */
export const SETTING_VALIDATORS: { [K in keyof Settings]: (value: unknown) => string | null } = {
  siteName: text(160),
  siteShortName: text(16),
  siteTagline: text(240),
  siteLanguage: (v) =>
    typeof v === "string" && /^[a-z]{2,3}(-[A-Z]{2})?$/.test(v)
      ? null
      : "Must be a language tag like en or id.",
  enabledLocales: (v) => {
    if (!Array.isArray(v) || v.some((tag) => !isLocale(tag))) return "Must be a list of language tags.";
    const error = validateLocales(v as string[]);
    return error;
  },
  localeRoutingMode: oneOf("default_only", "cookie_header", "prefix_optional"),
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
  publicNavigation: navigation,
};

/**
 * Cross-field rules applied after {@link SETTING_VALIDATORS}. The site (default) locale must stay
 * enabled so the fallback layer of the dictionary hierarchy always resolves; `current` is the
 * persisted settings used to fill in fields the patch does not change.
 */
export function settingsPatchErrors(
  patch: Partial<Settings>,
  current: Settings = DEFAULT_SETTINGS,
): Partial<Record<keyof Settings, string>> {
  const defaultLocale = patch.siteLanguage ?? current.siteLanguage;
  const locales = patch.enabledLocales ?? current.enabledLocales;
  if (!locales.includes(defaultLocale))
    return { enabledLocales: `The site language "${defaultLocale}" must stay enabled.` };
  return {};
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
    if (error) errors[name] = error;
    else patch[name] = value;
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
  if (patch.siteUrl !== undefined && patch.siteUrl !== current.siteUrl) risks.push("site_url_change");
  if (patch.hostMode === "allow_any" && current.hostMode !== "allow_any") risks.push("host_mode_allow_any");
  return risks;
}
