/**
 * Client-side gettext lookup over the core locale bundles (`locales/*.json`).
 *
 * The client shell has no Handlebars runtime, so it reads the same JSON
 * dictionaries the server uses: keys are the English source strings, values
 * are the translations. Lookup falls back to the English bundle and then to
 * the key itself, so a missing translation can never render blank.
 */
import coreEn from "../../../locales/en.json";
import coreId from "../../../locales/id.json";

/** Core locale bundles keyed by the English source string (gettext style). */
const BUNDLES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  en: coreEn,
  id: coreId,
};

/**
 * Translates one core UI string.
 * @param locale - effective locale (ISO 639-1), e.g. `id`.
 * @param key - English source string, exactly as it appears in `locales/en.json`.
 * @param vars - optional `{{name}}` interpolations.
 * @returns the translation, the English source, or the key itself when neither exists.
 */
export function translate(locale: string, key: string, vars?: Readonly<Record<string, string>>): string {
  const raw = BUNDLES[locale]?.[key] ?? BUNDLES.en?.[key] ?? key;
  if (vars === undefined) return raw;
  return raw.replace(/\{\{(\w+)\}\}/g, (match, name: string) => vars[name] ?? match);
}
