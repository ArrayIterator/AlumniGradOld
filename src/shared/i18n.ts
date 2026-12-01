/**
 * Locale → flag mapping for the i18n UI (SKILL §3).
 *
 * Flags merge the two ISO lists the skill names: the ISO 639-1 locale
 * (`id`, `en`, `jw`, …) resolves to an ISO 3166-1 alpha-2 country code
 * (`ID`, `US`, …), and the country code renders as a flag emoji built from
 * Unicode regional indicator symbols. Emoji is the single consistent
 * rendering everywhere — language switcher, Translations table, locale
 * picker — so no per-locale SVG asset is needed and a flag can never 404.
 * Unknown locales map to `null` (callers render the bare locale code).
 */

/** ISO 639-1 locale (optionally region-qualified) → ISO 3166-1 alpha-2 country. */
export const LOCALE_TO_COUNTRY: Readonly<Record<string, string>> = {
  ar: "SA",
  "ar-EG": "EG",
  da: "DK",
  de: "DE",
  en: "US",
  "en-AU": "AU",
  "en-CA": "CA",
  "en-GB": "GB",
  "en-US": "US",
  es: "ES",
  fi: "FI",
  fr: "FR",
  hi: "IN",
  id: "ID",
  it: "IT",
  ja: "JP",
  jw: "ID",
  ko: "KR",
  ms: "MY",
  nl: "NL",
  no: "NO",
  pl: "PL",
  pt: "BR",
  "pt-PT": "PT",
  ru: "RU",
  sv: "SE",
  th: "TH",
  tl: "PH",
  tr: "TR",
  uk: "UA",
  vi: "VN",
  zh: "CN",
  "zh-HK": "HK",
  "zh-TW": "TW",
};

/**
 * Maps a locale to its ISO 3166-1 alpha-2 country code.
 * @param locale - ISO 639-1 locale, optionally region-qualified (`en-GB`).
 * @returns the two-letter country code, or `null` when the locale is unknown.
 */
export function localeToCountryCode(locale: string): string | null {
  const normalized = locale.trim().replace("_", "-");
  const exact = LOCALE_TO_COUNTRY[normalized] ?? LOCALE_TO_COUNTRY[normalized.toLowerCase()];
  if (exact !== undefined) {
    return exact;
  }
  const base = normalized.split("-")[0]?.toLowerCase();
  if (base !== undefined) {
    const byBase = LOCALE_TO_COUNTRY[base];
    if (byBase !== undefined) {
      return byBase;
    }
  }
  return null;
}

/**
 * Renders an ISO 3166-1 alpha-2 country code as a flag emoji.
 * @param code - two-letter country code, case-insensitive.
 * @returns the flag emoji (e.g. `🇮🇩` for `ID`), or `""` for an invalid code.
 */
export function countryCodeToFlagEmoji(code: string): string {
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) {
    return "";
  }
  const base = 0x1f1e6;
  return String.fromCodePoint(base + (upper.charCodeAt(0) - 65), base + (upper.charCodeAt(1) - 65));
}

/**
 * Renders a locale as its flag emoji.
 * @param locale - ISO 639-1 locale, optionally region-qualified.
 * @returns the flag emoji (e.g. `🇮🇩` for `id`, `🇺🇸` for `en`, `🇬🇧` for `en-GB`),
 *   or `""` when the locale has no known country mapping.
 */
export function localeFlag(locale: string): string {
  const country = localeToCountryCode(locale);
  return country === null ? "" : countryCodeToFlagEmoji(country);
}
