/**
 * Pure i18n & timezone helpers shared by the Translations and Timezone
 * Settings mockup pages. This module has no React, store or browser imports
 * on purpose: every function here is unit-testable in `bun test` without a
 * browser, and the mockup pages are thin UI shells over it.
 *
 * Conventions (SKILL.md §3): gettext-style `{{__}}` / `{{_n}}` / `{{_x}}`
 * helpers, ISO 639-1 locales, IANA timezones, and ISO 8601 UTC storage with
 * `Intl.DateTimeFormat` display conversion.
 */

/**
 * One translatable string. `sourceKey` is the English source string (the
 * singular form for `{{_n}}`); `id` / `en` are the seeded bundle values and
 * DB overrides win over them at render time.
 */
export interface TranslationEntry {
  sourceKey: string;
  context: string;
  template: string;
  domain: "theme" | "core";
  helper: "__" | "_n" | "_x";
  id: string;
  en: string;
  note?: string;
}

/** DB translation overrides: `overrides[sourceKey][locale] = translated string`. */
export type TranslationOverrideMap = Record<string, Partial<Record<string, string>>>;

/** Translation coverage state, as shown by the All/Untranslated/Overridden tabs. */
export type TranslationStatus = "Translated" | "Untranslated" | "Overridden";

/** Filter values for the translation table (match {@link TranslationStatus}). */
export type TranslationFilter = "all" | "untranslated" | "overridden";

/**
 * Derives a key's status: any stored override wins (`Overridden`), otherwise
 * both seeded values must be non-empty (`Translated`), else `Untranslated`.
 */
export function translationStatus(
  entry: TranslationEntry,
  overrides: TranslationOverrideMap,
): TranslationStatus {
  const o = overrides[entry.sourceKey];
  if (o !== undefined && (o.id !== undefined || o.en !== undefined)) return "Overridden";
  return entry.id.trim() !== "" && entry.en.trim() !== "" ? "Translated" : "Untranslated";
}

/**
 * Resolves the display value for a locale: stored DB override first, then the
 * seeded bundle value.
 */
export function effectiveTranslation(
  entry: TranslationEntry,
  locale: "id" | "en",
  overrides: TranslationOverrideMap,
): string {
  return overrides[entry.sourceKey]?.[locale] ?? entry[locale];
}

/**
 * Reports whether an entry has a bundle default to reset to: at least one
 * seeded locale value is non-empty. Rows without a default cannot be reset —
 * clearing their override would leave nothing to display but the raw key.
 */
export function hasTranslationDefault(entry: Pick<TranslationEntry, "id" | "en">): boolean {
  return entry.id.trim() !== "" || entry.en.trim() !== "";
}

/**
 * Resets one translation row: deletes its DB override(s) so rendering falls back
 * to the bundle default. The key itself is never deleted.
 * @param overrides - current DB overrides (`overrides[sourceKey][locale]`).
 * @param sourceKey - key whose override(s) to drop.
 * @param locale - when given, only that locale's override is dropped; otherwise
 *   every locale override for the key is dropped.
 * @returns a new overrides map; the input is not mutated.
 */
export function resetTranslation(
  overrides: TranslationOverrideMap,
  sourceKey: string,
  locale?: string,
): TranslationOverrideMap {
  const current = overrides[sourceKey];
  if (current === undefined) return overrides;
  if (locale === undefined) {
    const { [sourceKey]: _dropped, ...rest } = overrides;
    return rest;
  }
  const { [locale]: _dropped, ...remaining } = current;
  if (Object.keys(remaining).length === 0) {
    const { [sourceKey]: _empty, ...rest } = overrides;
    return rest;
  }
  return { ...overrides, [sourceKey]: remaining };
}

/**
 * Resets every translation override at once: deletes all DB overrides so every
 * key renders from its bundle default again. Keys themselves are never deleted.
 * @returns an empty overrides map.
 */
export function resetAllTranslations(_overrides: TranslationOverrideMap): TranslationOverrideMap {
  return {};
}

/**
 * Filters translation entries by coverage status and a free-text query
 * matched against source key, context, template and note.
 */
export function filterTranslations(
  entries: readonly TranslationEntry[],
  filter: TranslationFilter,
  query: string,
  overrides: TranslationOverrideMap,
): TranslationEntry[] {
  const needle = query.trim().toLowerCase();
  return entries.filter((e) => {
    if (filter !== "all" && translationStatus(e, overrides).toLowerCase() !== filter) return false;
    if (needle === "") return true;
    return `${e.sourceKey} ${e.context} ${e.template} ${e.note ?? ""}`.toLowerCase().includes(needle);
  });
}

/**
 * Validates an ISO 639-1 language code: exactly two lowercase ASCII letters
 * (`id`, `en`, `jw`). Three-letter codes, regions (`id-ID`) and uppercase
 * are rejected.
 */
export function isValidLocaleCode(code: string): boolean {
  return /^[a-z]{2}$/.test(code);
}

/** One gettext key extracted from a theme template. */
export interface ScannedKey {
  helper: "__" | "_n" | "_x";
  sourceKey: string;
  /** Disambiguation context for `{{_x}}`; empty for `{{__}}` / `{{_n}}`. */
  context: string;
  /** Plural form for `{{_n}}`; absent for `{{__}}` / `{{_x}}`. */
  plural?: string;
  template: string;
}

const GETTEXT_RE = /\{\{\s*(__|_n|_x)\s+"((?:[^"\\]|\\.)*)"(?:\s+"((?:[^"\\]|\\.)*)")?/g;

/**
 * Extracts `{{__}}` / `{{_n}}` / `{{_x}}` keys from theme template sources.
 * @param sources - template sources keyed by template name without the
 *   `.hbs` extension (the shape of `TEMPLATE_SOURCES` in `theme-engine.ts`).
 * @returns one entry per gettext call, in source order; duplicate keys used
 *   by several templates are kept (each use is a distinct call site).
 */
export function scanThemeStrings(sources: Readonly<Record<string, string>>): ScannedKey[] {
  const found: ScannedKey[] = [];
  for (const [template, source] of Object.entries(sources)) {
    GETTEXT_RE.lastIndex = 0;
    let m: RegExpExecArray | null = GETTEXT_RE.exec(source);
    while (m !== null) {
      const helper = m[1] as ScannedKey["helper"];
      const second = m[3] ?? "";
      found.push({
        helper,
        sourceKey: m[2] ?? "",
        context: helper === "_x" ? second : "",
        ...(helper === "_n" && second !== "" ? { plural: second } : {}),
        template: `${template}.hbs`,
      });
      m = GETTEXT_RE.exec(source);
    }
  }
  return found;
}

/** IANA timezone option: identifier, standard-time UTC offset label and place. */
export interface TimezoneOption {
  id: string;
  offset: string;
  label: string;
}

/**
 * IANA timezone catalog (subset of the Phase 1 `src/shared/timezones.ts`
 * reference dataset). Offsets are standard-time labels; live previews use
 * `Intl.DateTimeFormat`, so daylight saving is applied correctly.
 */
export const IANA_TIMEZONES: TimezoneOption[] = [
  { id: "Asia/Jakarta", offset: "+07:00", label: "Jakarta, Indonesia (WIB)" },
  { id: "Asia/Makassar", offset: "+08:00", label: "Makassar, Indonesia (WITA)" },
  { id: "Asia/Jayapura", offset: "+09:00", label: "Jayapura, Indonesia (WIT)" },
  { id: "Asia/Singapore", offset: "+08:00", label: "Singapore" },
  { id: "Asia/Kuala_Lumpur", offset: "+08:00", label: "Kuala Lumpur, Malaysia" },
  { id: "Asia/Bangkok", offset: "+07:00", label: "Bangkok, Thailand" },
  { id: "Asia/Ho_Chi_Minh", offset: "+07:00", label: "Ho Chi Minh City, Vietnam" },
  { id: "Asia/Tokyo", offset: "+09:00", label: "Tokyo, Japan" },
  { id: "Asia/Shanghai", offset: "+08:00", label: "Shanghai, China" },
  { id: "Asia/Seoul", offset: "+09:00", label: "Seoul, South Korea" },
  { id: "Asia/Kolkata", offset: "+05:30", label: "Kolkata, India" },
  { id: "Asia/Dubai", offset: "+04:00", label: "Dubai, UAE" },
  { id: "Australia/Sydney", offset: "+10:00", label: "Sydney, Australia (+11:00 AEDT in summer)" },
  { id: "Pacific/Auckland", offset: "+12:00", label: "Auckland, New Zealand (+13:00 NZDT in summer)" },
  { id: "Europe/London", offset: "+00:00", label: "London, United Kingdom" },
  { id: "Europe/Paris", offset: "+01:00", label: "Paris, France" },
  { id: "Europe/Berlin", offset: "+01:00", label: "Berlin, Germany" },
  { id: "America/New_York", offset: "-05:00", label: "New York, United States" },
  { id: "America/Chicago", offset: "-06:00", label: "Chicago, United States" },
  { id: "America/Los_Angeles", offset: "-08:00", label: "Los Angeles, United States" },
  { id: "America/Sao_Paulo", offset: "-03:00", label: "São Paulo, Brazil" },
  { id: "UTC", offset: "+00:00", label: "Coordinated Universal Time" },
];

/** Fixed sample instant used by every preview (2026-12-15 11:05 UTC = 18:05 WIB). */
export const SAMPLE_INSTANT = "2026-12-15T11:05:00.000Z";

/**
 * Reports whether `timeZone` is a valid IANA identifier by asking
 * `Intl.DateTimeFormat` to resolve it; invalid zones throw `RangeError`.
 */
export function isValidTimezone(timeZone: string): boolean {
  if (timeZone.trim() === "") return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Hierarchical timezone resolution (SKILL.md §3): a per-user override wins;
 * a blank or missing override falls back to the institutional default.
 */
export function resolveTimezone(
  userOverride: string | null | undefined,
  institutionalDefault: string,
): string {
  const override = userOverride?.trim();
  return override !== undefined && override !== "" ? override : institutionalDefault;
}

/**
 * Short zone name for an instant, e.g. `WIB` (id-ID) or `GMT+7` (en-GB for
 * zones without a localized abbreviation in the runtime's ICU data).
 */
export function timezoneShortName(timeZone: string, date: Date, locale = "en-GB"): string {
  const part = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "short" })
    .formatToParts(date)
    .find((p) => p.type === "timeZoneName");
  return part?.value ?? timeZone;
}

/**
 * Formats an ISO instant in a zone with its label, e.g.
 * `15 Dec 2026, 18:05 GMT+7` (en-GB) or `15 Des 2026, 18.05 WIB` (id-ID)
 * for `Asia/Jakarta`.
 */
export function formatZoned(iso: string, timeZone: string, locale = "en-GB"): string {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
    timeZoneName: "short",
  }).format(new Date(iso));
}

/** Strict ISO 8601 UTC rendering of an instant (`YYYY-MM-DDTHH:mm:ss.sssZ`). */
export function formatIsoUtc(iso: string): string {
  return new Date(iso).toISOString();
}
