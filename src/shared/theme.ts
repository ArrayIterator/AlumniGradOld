/**
 * Theme engine core shared by the server renderer and the mockup preview: the template
 * fallback hierarchy, the built-in Handlebars helpers and the public template context.
 * Callers supply template sources, so the same logic works with on-disk themes (server)
 * and bundled text imports (browser preview).
 *
 * i18n is gettext-style and layered (see {@link createTranslator}): database admin
 * overrides beat the active theme bundle, which beats the core bundle, which beats the
 * `defaultLocale` bundle, which beats the raw source key. Dates are formatted with
 * `Intl.DateTimeFormat` against an explicit IANA timezone; storage and wire timestamps
 * stay ISO 8601 UTC and only presentation is localized.
 */
import Handlebars from "handlebars";
import { localeFlag } from "./i18n";
import { DEFAULT_TIMEZONE, isValidTimezone } from "./timezones";

/** Logical view names a theme can implement. */
export type TemplateName =
  | "index"
  | "landing"
  | "singular"
  | "post"
  | "page"
  | "announcement"
  | "archive"
  | "announcements"
  | "search"
  | "404"
  | "404-search"
  | "maintenance"
  | "error"
  | "agenda"
  | "events"
  | "event";

/** Fallback chains: first existing template wins. Required templates terminate each chain. */
export const TEMPLATE_HIERARCHY: Record<TemplateName, readonly TemplateName[]> = {
  index: ["index"],
  landing: ["landing", "page", "singular"],
  singular: ["singular"],
  post: ["post", "singular"],
  page: ["page", "singular"],
  announcement: ["announcement", "page", "singular"],
  archive: ["archive"],
  announcements: ["announcements", "archive"],
  search: ["search"],
  "404": ["404"],
  "404-search": ["404-search", "404"],
  maintenance: ["maintenance"],
  error: ["error"],
  agenda: ["agenda", "archive"],
  events: ["events", "archive"],
  event: ["event", "singular"],
};

/** Every template name, in hierarchy declaration order. */
export const TEMPLATE_NAMES = Object.keys(TEMPLATE_HIERARCHY) as TemplateName[];

/** Templates that every theme manifest must declare as required. */
export const REQUIRED_THEME_TEMPLATES = [
  "index",
  "landing",
  "singular",
  "archive",
  "search",
  "404",
  "maintenance",
  "error",
] as const satisfies readonly TemplateName[];

/** Partials every theme must ship under `partials/`. */
export const THEME_PARTIALS = ["head", "header", "footer", "post-card"] as const;

/** Narrows an arbitrary string to a known template name. */
export const isTemplateName = (name: string): name is TemplateName => Object.hasOwn(TEMPLATE_HIERARCHY, name);

/** A configurable theme option declared in `theme.json`. */
export interface ThemeConfigField {
  type: "color" | "select" | "boolean" | "text";
  default: string | boolean;
  label: string;
  options?: string[];
}

/** Parsed `theme.json` manifest. */
export interface ThemeManifest {
  name: string;
  slug: string;
  version: string;
  author: string;
  engine: "handlebars";
  templates: { required: TemplateName[]; optional: TemplateName[] };
  config: Record<string, ThemeConfigField>;
  /** Gettext text domain for the theme's strings (e.g. `alumnigrad`). */
  textDomain?: string;
  /** ISO 639-1 default locale (e.g. `id`); templates fall back to this bundle. */
  defaultLocale?: string;
  /** ISO 639-1 locales the theme ships bundles for (e.g. `["id", "en"]`). */
  supportedLocales?: string[];
}

/** Context shape shared by every public template. */
export interface ThemeContext {
  site: {
    name: string;
    short: string;
    tagline: string;
    /** Public URL of the site logo image; empty/absent renders the text brand-mark. */
    logoUrl?: string;
    url: string;
    lang: string;
    /** IANA timezone used for presentation dates (e.g. `Asia/Jakarta`). */
    timezone?: string;
    /** Locales enabled for locale routing, in preference order (default first). */
    locales?: string[];
    /** Alias of {@link locales} kept for templates/helpers that read `enabledLocales`. */
    enabledLocales?: string[];
    year: number;
    navigation: { label: string; url: string; active: boolean }[];
    /** Enabled state per module, so templates can hide links to disabled features. */
    modules: Record<string, boolean>;
    /**
     * WordPress-style taxonomy permalink bases (`Settings.categoryBase` /
     * `Settings.tagBase`); templates build category/tag links from these so a
     * custom base rewrites every link. Set by `baseContext`; absent only in
     * hand-built test fixtures that never render taxonomy links.
     */
    categoryBase?: string;
    tagBase?: string;
  };
  /** Effective request locale (ISO 639-1); mirrors `site.lang`. */
  locale?: string;
  theme: { policy: string; default: string };
  seo: {
    title: string;
    description: string;
    path: string;
    type: string;
    noindex?: boolean;
    canonical?: string;
  };
  /** Per-response CSP nonce applied to inline scripts emitted by `seo_head`. */
  csp_nonce?: string;
  template?: string;
  [key: string]: unknown;
}

/**
 * Resolves which template file renders a view.
 * @param view - logical view name (e.g. `announcement`).
 * @param available - template names present in the active theme.
 * @returns the resolved template and the full chain that was walked.
 * @throws when no template in the chain exists (a required template is missing).
 */
export function resolveTemplate(view: TemplateName, available: ReadonlySet<TemplateName>) {
  const chain = TEMPLATE_HIERARCHY[view];
  const resolved = chain.find((t) => available.has(t));
  if (!resolved) {
    throw new Error(`Theme is missing required template for "${view}" (${chain.join(" → ")})`);
  }
  return { resolved, chain };
}

/**
 * Lists the problems that make a theme unusable: required templates or partials that are missing.
 * @returns human-readable problems; empty when the theme is valid.
 */
export function validateTheme(
  manifest: ThemeManifest,
  templates: ReadonlySet<TemplateName>,
  partials: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];
  for (const name of manifest.templates.required) {
    if (!templates.has(name)) {
      problems.push(`missing required template ${name}.hbs`);
    }
  }
  for (const name of REQUIRED_THEME_TEMPLATES) {
    if (!manifest.templates.required.includes(name)) {
      problems.push(`manifest must declare ${name}.hbs as required`);
    }
  }
  for (const name of THEME_PARTIALS) {
    if (!partials.has(name)) {
      problems.push(`missing partial partials/${name}.hbs`);
    }
  }
  for (const view of TEMPLATE_NAMES) {
    if (!TEMPLATE_HIERARCHY[view].some((t) => templates.has(t))) {
      problems.push(`no template can render "${view}"`);
    }
  }
  return problems;
}

/** Fallback locale when no locale is configured anywhere. */
export const DEFAULT_LOCALE = "id";

/** Fallback IANA timezone when no timezone is configured anywhere (canonical catalog value). */
export { DEFAULT_TIMEZONE } from "./timezones";

/**
 * Validates an IANA timezone identifier against the runtime's `Intl` data.
 * @returns the identifier when valid, otherwise {@link DEFAULT_TIMEZONE}.
 */
export function resolveTimeZone(timeZone?: string): string {
  if (!timeZone) {
    return DEFAULT_TIMEZONE;
  }
  return isValidTimezone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
}

/**
 * Validates a BCP 47 / ISO 639-1 locale tag via `Intl.DateTimeFormat`.
 * @returns the tag when valid, otherwise {@link DEFAULT_LOCALE}.
 */
export function resolveLocale(locale?: string): string {
  if (!locale) {
    return DEFAULT_LOCALE;
  }
  try {
    new Intl.DateTimeFormat(locale);
    return locale;
  } catch {
    return DEFAULT_LOCALE;
  }
}

/** Options for {@link formatDateTokens}. */
export interface FormatDateOptions {
  /** IANA timezone to render in; defaults to {@link DEFAULT_TIMEZONE}. */
  timeZone?: string;
  /** BCP 47 locale for month/weekday names; defaults to {@link DEFAULT_LOCALE}. */
  locale?: string;
}

/**
 * Formats an ISO 8601 timestamp with `D`, `MMM`, `MMMM`, `YYYY`, `HH:mm`, `ddd`, `dddd`
 * tokens plus `z` (short zone label, e.g. `WIB`) and `ZZ` (numeric offset, e.g. `+07:00`),
 * rendered in the given IANA timezone via `Intl.DateTimeFormat` — never local server time.
 * @param iso - ISO 8601 timestamp (UTC storage format).
 * @param fmt - token format string, e.g. `D MMMM YYYY`.
 * @param opts - explicit timezone/locale; invalid values fall back to the defaults.
 * @returns the formatted date, or `""` for an empty/unparseable timestamp.
 */
export function formatDateTokens(
  iso: string | null | undefined,
  fmt: string,
  opts: FormatDateOptions = {},
): string {
  if (!iso) {
    return "";
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return "";
  }
  const timeZone = resolveTimeZone(opts.timeZone);
  const locale = resolveLocale(opts.locale);
  const longParts = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const shortParts = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "short",
    month: "short",
  }).formatToParts(d);
  const zoneShort =
    new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "short" })
      .formatToParts(d)
      .find((p) => p.type === "timeZoneName")?.value ?? "";
  const zoneOffsetRaw =
    new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
      .formatToParts(d)
      .find((p) => p.type === "timeZoneName")?.value ?? "";
  const part = (parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  const map: Record<string, string> = {
    YYYY: part(longParts, "year"),
    MMMM: part(longParts, "month"),
    MMM: part(shortParts, "month"),
    dddd: part(longParts, "weekday"),
    ddd: part(shortParts, "weekday"),
    HH: part(longParts, "hour"),
    mm: part(longParts, "minute"),
    D: part(longParts, "day"),
    ZZ: zoneOffsetRaw.replace(/^GMT/, "") || "+00:00",
    z: zoneShort,
  };
  return fmt.replace(/YYYY|MMMM|MMM|dddd|ddd|HH|mm|ZZ|z|D/g, (t) => map[t] ?? t);
}

/** Collapses HTML to plain text for excerpts and reading-time estimates. */
export const stripHtml = (html: string): string =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Inline anti-FOUC script: applies the admin policy / default scheme before first paint. */
export const ANTI_FOUC_SCRIPT =
  '(function(){var r=document.documentElement,p=r.dataset.themePolicy,d=r.dataset.themeDefault,t=p==="dark_only"?"dark":p==="light_only"?"light":d;if(t==="system")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";r.dataset.theme=t;})();';

// ---------------------------------------------------------------------------
// i18n: layered gettext-style dictionaries
// ---------------------------------------------------------------------------

/** One locale's source-key → translated-string map. */
export type TranslationBundle = Record<string, string>;

/** All locales' bundles, keyed by ISO 639-1 locale (`{ id: {...}, en: {...} }`). */
export interface TranslationDictionary {
  [locale: string]: TranslationBundle;
}

/**
 * A single database translation override row (the `translations` table, keyed by
 * `(locale, domain, context, source_key)`). `domain` distinguishes core vs theme
 * strings; `context` disambiguates identical source keys.
 */
export interface TranslationEntry {
  sourceKey: string;
  translation: string;
  locale: string;
  context?: string;
  domain?: "core" | "theme" | "db";
}

/** Separator between a gettext context and its source key (`msgctxt` convention, visible U+2404 so the key stays readable in JSON). */
export const TRANSLATION_CONTEXT_SEPARATOR = "␄";

/** Builds the dictionary key for a context-disambiguated source key. */
export const contextKey = (sourceKey: string, context: string): string =>
  `${context}${TRANSLATION_CONTEXT_SEPARATOR}${sourceKey}`;

/** Inputs for {@link createTranslator}. */
export interface TranslatorOptions {
  /** Effective locale (ISO 639-1); defaults to {@link defaultLocale}. */
  locale?: string;
  /** Fallback locale tried before the raw source key; defaults to `id`. */
  defaultLocale?: string;
  /** Core system bundle (`locales/<locale>.json`), flat or per-locale. */
  coreBundle?: TranslationBundle | TranslationDictionary;
  /** Active theme bundle (`themes/<slug>/locales/<locale>.json`), flat or per-locale. */
  themeBundle?: TranslationBundle | TranslationDictionary;
  /** Database admin overrides; entries win over every file bundle. */
  dbOverrides?: TranslationDictionary | TranslationBundle | TranslationEntry[];
}

/** Options for a single {@link Translator.translate} call. */
export interface TranslateOptions {
  /** Gettext context disambiguating identical source keys. */
  context?: string;
  /** Per-call locale override. */
  locale?: string;
}

/** Gettext-style translator bound to layered dictionaries. */
export interface Translator {
  /** Effective locale this translator renders in. */
  readonly locale: string;
  /** Fallback locale tried before the raw source key. */
  readonly defaultLocale: string;
  /**
   * Translates a source key, interpolating named `{{name}}` variables.
   * @param vars - values for `{{name}}` placeholders; unknown placeholders are left as-is.
   * @returns the translated string, or the interpolated source key when untranslated.
   */
  translate(sourceKey: string, vars?: Record<string, string | number>, opts?: TranslateOptions): string;
  /**
   * Translates a singular/plural pair by count.
   * @returns the translated form for `count` (each form is stored under its own source key).
   */
  translatePlural(
    singular: string,
    plural: string,
    count: number,
    vars?: Record<string, string | number>,
  ): string;
  /**
   * Translates a source key disambiguated by context.
   * @returns the context translation, falling back to the plain source-key translation.
   */
  translateWithContext(sourceKey: string, context: string, vars?: Record<string, string | number>): string;
}

/** Looks one key up in one bundle layer, trying `locale` then `fallbackLocale`. */
function lookupInBundle(
  bundle: TranslationBundle | TranslationDictionary | undefined,
  locale: string,
  fallbackLocale: string,
  key: string,
): string | undefined {
  if (!bundle) {
    return undefined;
  }
  const nested = (bundle as TranslationDictionary)[locale];
  if (nested && typeof nested === "object") {
    const hit = nested[key];
    if (typeof hit === "string") {
      return hit;
    }
  }
  const flat = (bundle as TranslationBundle)[key];
  if (typeof flat === "string") {
    return flat;
  }
  if (fallbackLocale !== locale) {
    const fallbackNested = (bundle as TranslationDictionary)[fallbackLocale];
    if (fallbackNested && typeof fallbackNested === "object") {
      const hit = fallbackNested[key];
      if (typeof hit === "string") {
        return hit;
      }
    }
  }
  return undefined;
}

/** Normalizes DB overrides (dictionary or entry rows) into a per-locale dictionary. */
function normalizeDbOverrides(
  dbOverrides: TranslatorOptions["dbOverrides"],
): TranslationDictionary | undefined {
  if (!dbOverrides) {
    return undefined;
  }
  if (Array.isArray(dbOverrides)) {
    const dict: TranslationDictionary = {};
    for (const entry of dbOverrides) {
      let bucket = dict[entry.locale];
      if (bucket === undefined) {
        bucket = {};
        dict[entry.locale] = bucket;
      }
      bucket[entry.context ? contextKey(entry.sourceKey, entry.context) : entry.sourceKey] =
        entry.translation;
    }
    return dict;
  }
  return dbOverrides as TranslationDictionary;
}

/** Interpolates named `{{name}}` placeholders; unknown names are left untouched. */
export function interpolateVars(text: string, vars: Record<string, string | number> | undefined): string {
  if (!vars) {
    return text;
  }
  return text.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (whole, name: string) =>
    Object.hasOwn(vars, name) ? String(vars[name]) : whole,
  );
}

/**
 * Builds a translator over the layered dictionaries.
 *
 * Resolution order per lookup is locale-major, then layer-major: for the effective
 * locale, DB overrides → theme bundle → core bundle; then the same three layers in
 * `defaultLocale`; finally the raw source key. Locale-major matters for English:
 * an `en` DB override (or `en` theme string) must win over an `id` bundle value
 * when rendering `en` — a layer-major scan would let the `id` theme bundle beat
 * the `en` core bundle. Overrides apply to every locale, including `en`.
 * @param options - locale, fallback locale and the three dictionary layers.
 * @returns a translator bound to those layers (dictionaries are read live, not copied).
 */
export function createTranslator(options: TranslatorOptions): Translator {
  const defaultLocale = resolveLocale(options.defaultLocale ?? DEFAULT_LOCALE);
  const locale = resolveLocale(options.locale ?? defaultLocale);
  const db = normalizeDbOverrides(options.dbOverrides);
  const layers = [db, options.themeBundle, options.coreBundle] as const;

  const lookup = (key: string, effectiveLocale: string): string | undefined => {
    const locales = effectiveLocale === defaultLocale ? [effectiveLocale] : [effectiveLocale, defaultLocale];
    for (const loc of locales) {
      for (const layer of layers) {
        // Passing the same locale as its own fallback keeps each pass to one locale.
        const hit = lookupInBundle(layer, loc, loc, key);
        if (hit !== undefined) {
          return hit;
        }
      }
    }
    return undefined;
  };

  return {
    locale,
    defaultLocale,
    translate(sourceKey, vars, opts) {
      const effectiveLocale = resolveLocale(opts?.locale ?? locale);
      const key = opts?.context ? contextKey(sourceKey, opts.context) : sourceKey;
      const hit =
        lookup(key, effectiveLocale) ?? (opts?.context ? lookup(sourceKey, effectiveLocale) : undefined);
      return interpolateVars(hit ?? sourceKey, vars);
    },
    translatePlural(singular, plural, count, vars) {
      const chosen = count === 1 ? singular : plural;
      return this.translate(chosen, { ...vars, count });
    },
    translateWithContext(sourceKey, context, vars) {
      return this.translate(sourceKey, vars, { context });
    },
  };
}

/**
 * Maps an ISO 639-1 locale to its Open Graph locale tag (`id` → `id_ID`, `en` → `en_US`).
 * @returns e.g. `id_ID` for `id`, `pt_BR` for `pt-BR`.
 */
export const ogLocaleTag = (locale: string): string => {
  const known: Record<string, string> = { id: "id_ID", en: "en_US" };
  const hit = known[locale.toLowerCase()];
  if (hit) {
    return hit;
  }
  const [lang = locale, region] = locale.split("-");
  return region
    ? `${lang.toLowerCase()}_${region.toUpperCase()}`
    : `${lang.toLowerCase()}_${lang.toUpperCase()}`;
};

/**
 * Builds a locale-prefixed absolute URL for an `hreflang` alternate.
 * @param siteUrl - canonical site origin without a trailing slash.
 * @param locale - ISO 639-1 locale for the alternate.
 * @param path - site-relative path without a locale prefix (`/` or `/archive/stories`).
 */
export const hreflangHref = (siteUrl: string, locale: string, path: string): string =>
  `${siteUrl}/${locale}${path === "/" ? "/" : path}`;

/** One gettext key extracted from a theme template. */
export interface ScannedThemeString {
  /** Helper used at the call site (`__`, `_n` or `_x`). */
  helper: "__" | "_n" | "_x";
  /** English source key (singular form for `_n`). */
  sourceKey: string;
  /** Disambiguation context for `_x`; empty otherwise. */
  context: string;
  /** Plural form for `_n`; absent otherwise. */
  plural?: string;
  /** Templates using the key, in first-seen order. */
  templates: string[];
}

const GETTEXT_RE = /\{\{\s*(__|_n|_x)\s+"((?:[^"\\]|\\.)*)"(?:\s+"((?:[^"\\]|\\.)*)")?/g;

/**
 * Extracts every `{{__}}` / `{{_n}}` / `{{_x}}` key from theme template sources.
 * This is the shared implementation behind "Scan Theme Strings" (the
 * `translation.scan` RPC and the mockup Translations page use the same scan,
 * so the admin UI and the server can never disagree about which keys exist).
 * @param sources - template sources keyed by template name without `.hbs`.
 * @returns unique keys in first-seen order, each with every template using it.
 */
export function scanThemeStrings(sources: Readonly<Record<string, string>>): ScannedThemeString[] {
  const found: ScannedThemeString[] = [];
  const index = new Map<string, ScannedThemeString>();
  for (const [template, source] of Object.entries(sources)) {
    GETTEXT_RE.lastIndex = 0;
    for (let m = GETTEXT_RE.exec(source); m !== null; m = GETTEXT_RE.exec(source)) {
      const helper = m[1] as ScannedThemeString["helper"];
      const sourceKey = m[2] ?? "";
      const second = m[3] ?? "";
      const context = helper === "_x" ? second : "";
      const plural = helper === "_n" && second !== "" ? second : undefined;
      const key = `${helper}␄${context}␄${sourceKey}␄${plural ?? ""}`;
      let entry = index.get(key);
      if (entry === undefined) {
        entry = { helper, sourceKey, context, ...(plural !== undefined ? { plural } : {}), templates: [] };
        index.set(key, entry);
        found.push(entry);
      }
      if (!entry.templates.includes(`${template}.hbs`)) {
        entry.templates.push(`${template}.hbs`);
      }
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Theme runtime
// ---------------------------------------------------------------------------

/** Inputs for {@link createThemeRuntime}. */
export interface ThemeRuntimeOptions {
  /** Template sources keyed by template name; only templates the theme ships. */
  templates: Partial<Record<TemplateName, string>>;
  /** Partial sources keyed by partial name (e.g. `head`). */
  partials: Record<string, string>;
  /** Maps a theme-relative asset path (`css/theme.css`) to a public URL. */
  assetUrl: (path: string) => string;
  /** Effective theme configuration values (manifest defaults merged with admin overrides). */
  config: Record<string, unknown>;
  /** Effective locale for helpers when the render context carries none; defaults to `defaultLocale`. */
  locale?: string;
  /** Fallback locale for untranslated keys; defaults to `id`. */
  defaultLocale?: string;
  /**
   * Layered dictionaries, each keyed by locale. Helpers resolve the per-render locale
   * from the template context (`site.lang`) and read these bundles live, so one runtime
   * serves every enabled locale.
   */
  dictionaries?: {
    core?: TranslationDictionary;
    theme?: TranslationDictionary;
    dbOverrides?: TranslationDictionary | TranslationEntry[];
  };
}

/** Result of rendering a view through the hierarchy. */
export interface RenderResult {
  html: string;
  resolved: TemplateName;
  chain: readonly TemplateName[];
}

/** A compiled theme bound to its own Handlebars environment. */
export interface ThemeRuntime {
  /** Template names present in this theme. */
  readonly available: ReadonlySet<TemplateName>;
  /**
   * Renders a view through the fallback hierarchy.
   * @param available - overrides the theme's template set (used by the preview to simulate fallbacks).
   * @throws when the hierarchy cannot be resolved.
   */
  render(view: TemplateName, ctx: ThemeContext, available?: ReadonlySet<TemplateName>): RenderResult;
}

/** Reads the render context's locale, falling back to the runtime options. */
function helperLocale(options: ThemeRuntimeOptions, helperOptions: Handlebars.HelperOptions): string {
  const root = (helperOptions.data as { root?: ThemeContext } | undefined)?.root;
  return resolveLocale(root?.site?.lang ?? root?.locale ?? options.locale ?? options.defaultLocale);
}

/** Builds a translator for one helper invocation, using the render context's locale. */
function helperTranslator(options: ThemeRuntimeOptions, helperOptions: Handlebars.HelperOptions): Translator {
  // Optional layers are omitted (not `undefined`) under `exactOptionalPropertyTypes`.
  return createTranslator({
    locale: helperLocale(options, helperOptions),
    defaultLocale: options.defaultLocale ?? DEFAULT_LOCALE,
    ...(options.dictionaries?.theme !== undefined ? { themeBundle: options.dictionaries.theme } : {}),
    ...(options.dictionaries?.core !== undefined ? { coreBundle: options.dictionaries.core } : {}),
    ...(options.dictionaries?.dbOverrides !== undefined
      ? { dbOverrides: options.dictionaries.dbOverrides }
      : {}),
  });
}

/** Splits a helper's hash into interpolation vars, dropping reserved keys. */
function helperVars(
  helperOptions: Handlebars.HelperOptions,
  reserved: readonly string[],
): Record<string, string | number> {
  const vars: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(helperOptions.hash as Record<string, unknown>)) {
    if (reserved.includes(key)) {
      continue;
    }
    if (typeof value === "string" || typeof value === "number") {
      vars[key] = value;
    }
  }
  return vars;
}

/**
 * Compiles a theme into an isolated Handlebars environment with the built-in helpers
 * (`seo_head`, `asset`, `date_format`, `excerpt`, `reading_time`, `pagination`, `theme_config`,
 * `lowercase`, plus gettext `__`, `_n`, `_x`). Templates compile lazily and are cached
 * for the lifetime of the runtime.
 *
 * The `__` / `_n` / `_x` helpers resolve the locale per render from `site.lang`
 * (falling back to the runtime `locale` / `defaultLocale` options) and interpolate
 * named `{{name}}` variables from the helper hash, e.g.
 * `{{__ "Welcome back, {{name}}" name=user.name}}`.
 */
export function createThemeRuntime(options: ThemeRuntimeOptions): ThemeRuntime {
  const hb = Handlebars.create();
  const esc = hb.escapeExpression;
  hb.registerPartial(options.partials);

  hb.registerHelper("asset", (path: string) => options.assetUrl(String(path)));
  hb.registerHelper("theme_config", (key: string) => options.config[key] ?? "");
  hb.registerHelper("lowercase", (s: unknown) => String(s ?? "").toLowerCase());
  /** Strict equality for template conditionals (e.g. marking the active locale). */
  hb.registerHelper("eq", (a: unknown, b: unknown) => a === b);
  /**
   * Flag emoji for an ISO 639-1 locale (`id` → `🇮🇩`, `en` → `🇺🇸`), from the
   * shared locale → country mapping; `""` when the locale has no known flag.
   */
  hb.registerHelper("locale_flag", (locale: unknown) => localeFlag(typeof locale === "string" ? locale : ""));
  hb.registerHelper("date_format", (iso: string, fmt: unknown, helperOptions: Handlebars.HelperOptions) => {
    const root = (helperOptions.data as { root?: ThemeContext } | undefined)?.root;
    const hash = helperOptions.hash as { timeZone?: unknown; locale?: unknown };
    const timeZone = typeof hash.timeZone === "string" ? hash.timeZone : root?.site?.timezone;
    const locale = typeof hash.locale === "string" ? hash.locale : root?.site?.lang;
    return formatDateTokens(iso, typeof fmt === "string" ? fmt : "D MMM YYYY", {
      // Optional fields are omitted (not `undefined`) under `exactOptionalPropertyTypes`.
      ...(timeZone !== undefined ? { timeZone } : {}),
      ...(locale !== undefined ? { locale } : {}),
    });
  });
  hb.registerHelper("__", (sourceKey: unknown, helperOptions: Handlebars.HelperOptions) => {
    const hash = helperOptions.hash as { context?: unknown; locale?: unknown };
    const context = typeof hash.context === "string" ? hash.context : undefined;
    const locale = typeof hash.locale === "string" ? hash.locale : undefined;
    return helperTranslator(options, helperOptions).translate(
      String(sourceKey ?? ""),
      helperVars(helperOptions, ["context", "locale"]),
      {
        // Optional fields are omitted (not `undefined`) under `exactOptionalPropertyTypes`.
        ...(context !== undefined ? { context } : {}),
        ...(locale !== undefined ? { locale } : {}),
      },
    );
  });
  hb.registerHelper("_n", (singular: unknown, plural: unknown, helperOptions: Handlebars.HelperOptions) => {
    const hash = helperOptions.hash as { count?: unknown };
    const count = Number(hash.count ?? 1);
    return helperTranslator(options, helperOptions).translatePlural(
      String(singular ?? ""),
      String(plural ?? ""),
      Number.isFinite(count) ? count : 1,
      helperVars(helperOptions, ["count"]),
    );
  });
  hb.registerHelper("_x", (sourceKey: unknown, context: unknown, helperOptions: Handlebars.HelperOptions) =>
    helperTranslator(options, helperOptions).translateWithContext(
      String(sourceKey ?? ""),
      String(context ?? ""),
      helperVars(helperOptions, []),
    ),
  );
  hb.registerHelper("reading_time", (html: string) =>
    Math.max(1, Math.round(stripHtml(html ?? "").split(" ").length / 200)),
  );
  hb.registerHelper("excerpt", (html: string, helper: Handlebars.HelperOptions) => {
    const words = Number(helper.hash.words ?? 30);
    const parts = stripHtml(html ?? "").split(" ");
    return parts.slice(0, words).join(" ") + (parts.length > words ? "…" : "");
  });
  hb.registerHelper(
    "pagination",
    function (this: { pagination?: { page: number; pages: number; base: string } }) {
      const p = this.pagination;
      if (!p || p.pages < 2) {
        return "";
      }
      const links = Array.from({ length: p.pages }, (_, i) =>
        i + 1 === p.page
          ? `<span class="current" aria-current="page">${i + 1}</span>`
          : `<a href="${esc(p.base)}?page=${i + 1}">${i + 1}</a>`,
      ).join("");
      return new hb.SafeString(`<nav class="pagination" aria-label="Pagination">${links}</nav>`);
    },
  );
  hb.registerHelper("seo_head", (helper: Handlebars.HelperOptions) => {
    const root = helper.data.root as ThemeContext;
    const seo = root.seo;
    const canonical = seo.canonical ?? `${root.site.url}${seo.path}`;
    const nonce = root.csp_nonce ? ` nonce="${esc(root.csp_nonce)}"` : "";
    const jsonLd = JSON.stringify({
      "@context": "https://schema.org",
      "@type": seo.type,
      name: seo.title,
      url: canonical,
    }).replace(/</g, "\\u003c");
    // hreflang alternates + og:locale live here and nowhere else: head.hbs must not
    // duplicate them. `seo.path` is the locale-stripped canonical path (see public.ts).
    const locales = root.site.locales ?? root.site.enabledLocales ?? [];
    const lang = root.site.lang ?? DEFAULT_LOCALE;
    const hreflang = locales.map(
      (locale) =>
        `<link rel="alternate" hreflang="${esc(locale)}" href="${esc(hreflangHref(root.site.url, locale, seo.path))}">`,
    );
    const ogAlternates = locales
      .filter((locale) => locale !== lang)
      .map((locale) => `<meta property="og:locale:alternate" content="${esc(ogLocaleTag(locale))}">`);
    return new hb.SafeString(
      [
        `<title>${esc(seo.title)}</title>`,
        `<meta name="description" content="${esc(seo.description)}">`,
        seo.noindex ? `<meta name="robots" content="noindex">` : "",
        `<link rel="canonical" href="${esc(canonical)}">`,
        ...hreflang,
        locales.length > 0 ? `<link rel="alternate" hreflang="x-default" href="${esc(canonical)}">` : "",
        `<meta property="og:type" content="${seo.type === "Article" ? "article" : "website"}">`,
        `<meta property="og:title" content="${esc(seo.title)}">`,
        `<meta property="og:description" content="${esc(seo.description)}">`,
        `<meta property="og:url" content="${esc(canonical)}">`,
        `<meta property="og:locale" content="${esc(ogLocaleTag(lang))}">`,
        ...ogAlternates,
        `<meta name="twitter:card" content="summary_large_image">`,
        `<script type="application/ld+json"${nonce}>${jsonLd}</script>`,
        `<script${nonce}>${ANTI_FOUC_SCRIPT}</script>`,
      ]
        .filter(Boolean)
        .join("\n  "),
    );
  });

  const available = new Set(Object.keys(options.templates).filter(isTemplateName));
  const compiled = new Map<TemplateName, Handlebars.TemplateDelegate>();

  return {
    available,
    render(view, ctx, override) {
      const { resolved, chain } = resolveTemplate(view, override ?? available);
      let fn = compiled.get(resolved);
      if (!fn) {
        const source = options.templates[resolved];
        if (source === undefined) {
          throw new Error(`Template "${resolved}" is not part of this theme`);
        }
        fn = hb.compile(source);
        compiled.set(resolved, fn);
      }
      return { html: fn({ ...ctx, template: resolved }), resolved, chain };
    },
  };
}

/** Extracts the default value of every manifest config field. */
export const themeConfigDefaults = (manifest: Pick<ThemeManifest, "config">): Record<string, unknown> =>
  Object.fromEntries(Object.entries(manifest.config).map(([k, v]) => [k, v.default]));
