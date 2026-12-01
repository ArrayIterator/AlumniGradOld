/**
 * Loads a theme directory from disk into a validated, compiled {@link ThemeRuntime},
 * together with the core and theme locale bundles for every supported locale.
 * Missing locale files are not an error: the locale simply contributes an empty bundle
 * and lookups fall back through the layered resolution (see `src/shared/theme.ts`).
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  createThemeRuntime,
  TEMPLATE_HIERARCHY,
  type TemplateName,
  type ThemeManifest,
  type ThemeRuntime,
  type TranslationBundle,
  type TranslationDictionary,
  themeConfigDefaults,
  validateTheme,
} from "../../shared/theme";

/** A loaded theme. */
export interface LoadedTheme {
  manifest: ThemeManifest;
  runtime: ThemeRuntime;
}

/** Theme slugs are directory names; this pattern keeps them out of path traversal territory. */
export const THEME_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Reads one `<locale>.json` bundle, keeping only string → string entries.
 * @param dir - directory holding the bundle (e.g. `locales/` or `themes/<slug>/locales/`).
 * @param locale - ISO 639-1 locale, e.g. `id`.
 * @returns the bundle, or an empty bundle when the file is missing or malformed.
 */
export async function loadLocaleBundle(dir: string, locale: string): Promise<TranslationBundle> {
  try {
    const file = Bun.file(join(dir, `${locale}.json`));
    if (!(await file.exists())) {
      return {};
    }
    const parsed: unknown = await file.json();
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const bundle: TranslationBundle = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") {
        bundle[key] = value;
      }
    }
    return bundle;
  } catch {
    return {};
  }
}

/**
 * Loads every supported locale's core and theme bundles.
 * @param localesDir - core bundles directory (`locales/` at the repository root).
 * @param themeDir - active theme directory holding `locales/<locale>.json`.
 * @param locales - locales to load, in preference order.
 * @returns per-locale core and theme dictionaries (empty per locale when files are absent).
 */
export async function loadLocaleDictionaries(
  localesDir: string,
  themeDir: string,
  locales: readonly string[],
): Promise<{ core: TranslationDictionary; theme: TranslationDictionary }> {
  const core: TranslationDictionary = {};
  const theme: TranslationDictionary = {};
  for (const locale of locales) {
    core[locale] = await loadLocaleBundle(localesDir, locale);
    theme[locale] = await loadLocaleBundle(join(themeDir, "locales"), locale);
  }
  return { core, theme };
}

/**
 * Normalizes a raw `theme.json` manifest to the {@link ThemeManifest} shape.
 *
 * `theme.json` ships snake_case keys (`default_locale`, `supported_locales`,
 * `text_domain`, per SKILL §3), while the manifest interface and the loader
 * read camelCase (`defaultLocale`, `supportedLocales`, `textDomain`). Without
 * this mapping the loader silently fell back to `["id"]`, so the `en`
 * dictionaries were never loaded and every `/en/` page rendered `{{__}}`
 * strings in Indonesian. Unknown keys pass through untouched; the `config`
 * block keeps its snake_case field names, which templates read verbatim via
 * `theme_config` (e.g. `hero_style`).
 * @param raw - parsed `theme.json` contents.
 * @returns the manifest with locale keys normalized to camelCase.
 */
export function normalizeThemeManifest(raw: Record<string, unknown>): ThemeManifest {
  const pickString = (camel: string, snake: string): string | undefined => {
    const value = raw[camel] ?? raw[snake];
    return typeof value === "string" ? value : undefined;
  };
  const pickStrings = (camel: string, snake: string): string[] | undefined => {
    const value = raw[camel] ?? raw[snake];
    return Array.isArray(value) && value.every((entry) => typeof entry === "string")
      ? (value as string[])
      : undefined;
  };
  const manifest = raw as unknown as ThemeManifest;
  const normalized: ThemeManifest = { ...manifest };
  const textDomain = pickString("textDomain", "text_domain");
  if (textDomain !== undefined) {
    normalized.textDomain = textDomain;
  }
  const defaultLocale = pickString("defaultLocale", "default_locale");
  if (defaultLocale !== undefined) {
    normalized.defaultLocale = defaultLocale;
  }
  const supportedLocales = pickStrings("supportedLocales", "supported_locales");
  if (supportedLocales !== undefined) {
    normalized.supportedLocales = supportedLocales;
  }
  return normalized;
}

/**
 * Reads `theme.json`, every known `*.hbs` template and `partials/*.hbs`, validates the set and compiles it.
 * @param version - cache-busting token appended to asset URLs.
 * @param localesDir - core `locales/` directory; defaults to `<themesDir>/../locales`.
 * @throws when the slug is malformed or the theme fails validation.
 */
export async function loadTheme(
  themesDir: string,
  slug: string,
  version: string,
  localesDir: string = join(themesDir, "..", "locales"),
): Promise<LoadedTheme> {
  if (!THEME_SLUG_PATTERN.test(slug)) {
    throw new Error(`Invalid theme slug: ${slug}`);
  }
  const dir = join(themesDir, slug);
  const manifest = normalizeThemeManifest(
    (await Bun.file(join(dir, "theme.json")).json()) as Record<string, unknown>,
  );
  const templates: Partial<Record<TemplateName, string>> = {};
  for (const name of Object.keys(TEMPLATE_HIERARCHY) as TemplateName[]) {
    const file = Bun.file(join(dir, `${name}.hbs`));
    if (await file.exists()) {
      templates[name] = await file.text();
    }
  }
  const partials: Record<string, string> = {};
  for (const file of await readdir(join(dir, "partials")).catch(() => [] as string[])) {
    if (file.endsWith(".hbs")) {
      partials[file.slice(0, -4)] = await Bun.file(join(dir, "partials", file)).text();
    }
  }
  const problems = validateTheme(
    manifest,
    new Set(Object.keys(templates) as TemplateName[]),
    new Set(Object.keys(partials)),
  );
  if (problems.length) {
    throw new Error(`Theme "${slug}" is invalid: ${problems.join("; ")}`);
  }
  const defaultLocale = manifest.defaultLocale ?? "id";
  const supportedLocales = manifest.supportedLocales?.length
    ? [defaultLocale, ...manifest.supportedLocales.filter((locale) => locale !== defaultLocale)]
    : [defaultLocale];
  const dictionaries = await loadLocaleDictionaries(localesDir, dir, supportedLocales);
  const runtime = createThemeRuntime({
    templates,
    partials,
    assetUrl: (path) => `/assets/themes/${slug}/${path.replace(/^\/+/, "")}?v=${encodeURIComponent(version)}`,
    config: themeConfigDefaults(manifest),
    locale: defaultLocale,
    defaultLocale,
    dictionaries,
  });
  return { manifest, runtime };
}
