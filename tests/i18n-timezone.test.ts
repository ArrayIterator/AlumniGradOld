/**
 * i18n + timezone suite (SKILL §3): the IANA catalog, hierarchical timezone
 * resolution, the layered gettext translator (including English overrides and
 * locale-major fallback), the `{{__}}` / `{{_n}}` / `{{_x}}` Handlebars helpers,
 * locale routing (`prefix_optional` + `cookie_header`), locale → flag mapping,
 * translation reset semantics, and full Indonesian (`id`) bundle coverage.
 */
import { describe, expect, test } from "bun:test";
import coreEn from "../locales/en.json";
import coreId from "../locales/id.json";
import {
  effectiveTranslation,
  filterTranslations,
  hasTranslationDefault,
  isValidLocaleCode,
  resetAllTranslations,
  resetTranslation,
  scanThemeStrings as scanMockupThemeStrings,
  translationStatus,
} from "../mockup/src/lib/i18n";
import { PARTIAL_SOURCES, TEMPLATE_SOURCES } from "../mockup/src/lib/theme-engine";
import {
  enabledLocalesFor,
  resolveLocaleFromAcceptLanguage,
  resolveLocaleFromCookie,
  resolveLocalePrefix,
} from "../src/server/http/public";
import { countryCodeToFlagEmoji, localeFlag, localeToCountryCode } from "../src/shared/i18n";
import {
  createThemeRuntime,
  createTranslator,
  formatDateTokens,
  hreflangHref,
  ogLocaleTag,
  scanThemeStrings,
  type ThemeContext,
} from "../src/shared/theme";
import {
  DEFAULT_TIMEZONE,
  durationToMilliseconds,
  formatInTimezone,
  formatIsoDuration,
  getTimezoneOffset,
  isValidTimezone,
  parseIsoDuration,
  resolveTimezone,
  TIMEZONES,
  TIMEZONES_BY_REGION,
} from "../src/shared/timezones";
import themeEn from "../themes/default/locales/en.json";
import themeId from "../themes/default/locales/id.json";

const INSTANT = "2026-12-15T11:05:00.000Z"; // 18:05 WIB, 11:05 UTC

describe("IANA timezone catalog", () => {
  test("contains Asia/Jakarta at +07:00 and groups by region", () => {
    expect(DEFAULT_TIMEZONE).toBe("Asia/Jakarta");
    const jakarta = TIMEZONES.find((t) => t.id === "Asia/Jakarta");
    expect(jakarta).toBeDefined();
    expect(jakarta?.offset).toBe("+07:00");
    expect(jakarta?.region).toBe("Asia");
    expect(jakarta?.city).toBe("Jakarta");
    expect(TIMEZONES_BY_REGION.Asia.map((t) => t.id)).toContain("Asia/Jakarta");
    expect(TIMEZONES_BY_REGION.Asia.map((t) => t.id)).toContain("Asia/Makassar");
    expect(TIMEZONES_BY_REGION.Asia.map((t) => t.id)).toContain("Asia/Jayapura");
    expect(new Set(TIMEZONES.map((t) => t.id)).size).toBe(TIMEZONES.length);
  });

  test("validates identifiers through Intl", () => {
    expect(isValidTimezone("Asia/Jakarta")).toBe(true);
    expect(isValidTimezone("America/New_York")).toBe(true);
    expect(isValidTimezone("Not/AZone")).toBe(false);
    expect(isValidTimezone("")).toBe(false);
  });

  test("computes DST-aware offsets per instant", () => {
    const winter = new Date("2026-01-15T12:00:00.000Z");
    const summer = new Date("2026-07-15T12:00:00.000Z");
    expect(getTimezoneOffset("Asia/Jakarta", winter)).toBe("+07:00");
    expect(getTimezoneOffset("Asia/Jakarta", summer)).toBe("+07:00");
    expect(getTimezoneOffset("America/New_York", winter)).toBe("-05:00");
    expect(getTimezoneOffset("America/New_York", summer)).toBe("-04:00");
    expect(() => getTimezoneOffset("Not/AZone")).toThrow(RangeError);
  });

  test("resolves hierarchically: user > member > institutional default", () => {
    expect(resolveTimezone("Europe/Paris", "Asia/Tokyo", "Asia/Jakarta")).toBe("Europe/Paris");
    expect(resolveTimezone(null, "Asia/Tokyo", "Asia/Jakarta")).toBe("Asia/Tokyo");
    expect(resolveTimezone(undefined, undefined, "Asia/Jakarta")).toBe("Asia/Jakarta");
    expect(resolveTimezone(null, null, null)).toBe("Asia/Jakarta");
    expect(resolveTimezone("Bogus/Zone", "Asia/Tokyo", "Asia/Jakarta")).toBe("Asia/Tokyo");
  });

  test("formats with an explicit zone label", () => {
    const id = formatInTimezone(INSTANT, "Asia/Jakarta", "id-ID");
    expect(id).toContain("WIB");
    expect(id).toContain("18.05");
    const utc = formatInTimezone(INSTANT, "UTC", "en-GB");
    expect(utc).toContain("11:05");
    expect(() => formatInTimezone("not-a-date")).toThrow(RangeError);
    expect(() => formatInTimezone(INSTANT, "Bogus/Zone")).toThrow(RangeError);
  });

  test("parses and formats ISO 8601 durations", () => {
    expect(parseIsoDuration("P7D")).toEqual({ weeks: 0, days: 7, hours: 0, minutes: 0, seconds: 0 });
    expect(parseIsoDuration("PT1H30M")).toEqual({ weeks: 0, days: 0, hours: 1, minutes: 30, seconds: 0 });
    expect(formatIsoDuration({ weeks: 1, days: 2, hours: 3, minutes: 0, seconds: 0 })).toBe("P1W2DT3H");
    expect(formatIsoDuration({ weeks: 0, days: 0, hours: 0, minutes: 0, seconds: 0 })).toBe("PT0S");
    expect(durationToMilliseconds(parseIsoDuration("P7D"))).toBe(7 * 24 * 60 * 60 * 1000);
    expect(() => parseIsoDuration("7 days")).toThrow(RangeError);
    expect(() => parseIsoDuration("P")).toThrow(RangeError);
  });
});

describe("layered gettext translator", () => {
  const core = { id: { Hello: "Halo", Shared: "Inti id" }, en: { Hello: "Hello", Shared: "Core en" } };
  const theme = {
    id: { Hello: "Halo tema", Themed: "Tema id" },
    en: { Hello: "Hello theme", Themed: "Theme en" },
  };

  test("resolves DB override > theme > core, per locale", () => {
    const t = createTranslator({
      locale: "id",
      defaultLocale: "id",
      coreBundle: core,
      themeBundle: theme,
      dbOverrides: [{ sourceKey: "Hello", translation: "Halo admin", locale: "id" }],
    });
    expect(t.translate("Hello")).toBe("Halo admin");
    expect(t.translate("Themed")).toBe("Tema id");
    expect(t.translate("Shared")).toBe("Inti id");
    expect(t.translate("Missing key")).toBe("Missing key");
  });

  test("English can be overridden too — overrides apply to en as well as id", () => {
    const t = createTranslator({
      locale: "en",
      defaultLocale: "id",
      coreBundle: core,
      themeBundle: theme,
      dbOverrides: [
        { sourceKey: "Hello", translation: "Howdy (custom)", locale: "en" },
        { sourceKey: "Hello", translation: "Halo admin", locale: "id" },
      ],
    });
    expect(t.translate("Hello")).toBe("Howdy (custom)");
    const tid = createTranslator({
      locale: "id",
      defaultLocale: "id",
      coreBundle: core,
      themeBundle: theme,
      dbOverrides: [
        { sourceKey: "Hello", translation: "Howdy (custom)", locale: "en" },
        { sourceKey: "Hello", translation: "Halo admin", locale: "id" },
      ],
    });
    expect(tid.translate("Hello")).toBe("Halo admin");
  });

  test("en and id overrides are independent of each other", () => {
    const t = createTranslator({
      locale: "en",
      defaultLocale: "id",
      coreBundle: core,
      themeBundle: theme,
      dbOverrides: [{ sourceKey: "Shared", translation: "Custom en", locale: "en" }],
    });
    expect(t.translate("Shared")).toBe("Custom en");
    expect(t.translate("Shared", undefined, { locale: "id" })).toBe("Inti id");
  });

  test("locale-major fallback: theme en beats core id when rendering en", () => {
    const t = createTranslator({
      locale: "en",
      defaultLocale: "id",
      coreBundle: { id: { OnlyCore: "Hanya inti" }, en: {} },
      themeBundle: { id: {}, en: { OnlyCore: "Theme en wins" } },
    });
    expect(t.translate("OnlyCore")).toBe("Theme en wins");
  });

  test("falls back to the default locale, then the raw source key", () => {
    const t = createTranslator({
      locale: "id",
      defaultLocale: "en",
      coreBundle: { en: { OnlyEn: "English only" } },
    });
    expect(t.translate("OnlyEn")).toBe("English only");
    expect(t.translate("Nowhere")).toBe("Nowhere");
  });

  test("interpolates vars, plurals and context", () => {
    const t = createTranslator({
      locale: "id",
      defaultLocale: "id",
      coreBundle: {
        id: {
          "Welcome back, {{name}}": "Selamat datang kembali, {{name}}",
          "{{count}} result": "{{count}} hasil",
          "{{count}} results": "{{count}} hasil",
          "verb␄Join": "Gabung",
        },
      },
    });
    expect(t.translate("Welcome back, {{name}}", { name: "Aditya" })).toBe("Selamat datang kembali, Aditya");
    expect(t.translatePlural("{{count}} result", "{{count}} results", 1)).toBe("1 hasil");
    expect(t.translatePlural("{{count}} result", "{{count}} results", 5)).toBe("5 hasil");
    expect(t.translateWithContext("Join", "verb")).toBe("Gabung");
    expect(t.translate("Unknown {{name}}", { name: "x" })).toBe("Unknown x");
  });
});

describe("date formatting is IANA-aware, never local server time", () => {
  test("same instant renders in the requested zone with zone tokens", () => {
    const jakarta = formatDateTokens(INSTANT, "D MMMM YYYY · HH:mm z (ZZ)", {
      timeZone: "Asia/Jakarta",
      locale: "id",
    });
    expect(jakarta).toContain("18:05");
    expect(jakarta).toContain("WIB");
    expect(jakarta).toContain("+07:00");
    const utc = formatDateTokens(INSTANT, "HH:mm", { timeZone: "UTC", locale: "en" });
    expect(utc).toBe("11:05");
    expect(formatDateTokens("garbage", "D MMM YYYY")).toBe("");
    expect(formatDateTokens(null, "D MMM YYYY")).toBe("");
  });
});

describe("theme string scanning", () => {
  test("shared scanner dedupes keys and records templates, plural and context", () => {
    const found = scanThemeStrings({
      index: `{{__ "Hello"}} {{_n "{{count}} result" "{{count}} results" count=n}}`,
      post: `{{__ "Hello"}} {{_x "Post" "verb"}}`,
    });
    expect(found).toHaveLength(3);
    expect(found.find((k) => k.sourceKey === "Hello")?.templates).toEqual(["index.hbs", "post.hbs"]);
    const plural = found.find((k) => k.helper === "_n");
    expect(plural?.plural).toBe("{{count}} results");
    const ctx = found.find((k) => k.helper === "_x");
    expect(ctx?.context).toBe("verb");
  });

  test("mockup scanner finds the same keys from the bundled templates and partials", () => {
    const found = scanMockupThemeStrings({ ...TEMPLATE_SOURCES, ...PARTIAL_SOURCES });
    expect(found.length).toBeGreaterThan(50);
    expect(
      found.some((k) => k.sourceKey === "Stay connected to {{short}} — wherever your career takes you."),
    ).toBe(true);
    expect(found.some((k) => k.helper === "_n")).toBe(true);
    expect(found.some((k) => k.helper === "_x" && k.sourceKey === "Join")).toBe(true);
  });
});

describe("locale → flag mapping (ISO 639-1 + ISO 3166-1 alpha-2)", () => {
  test("maps locales to countries and flags", () => {
    expect(localeToCountryCode("id")).toBe("ID");
    expect(localeToCountryCode("en")).toBe("US");
    expect(localeToCountryCode("en-GB")).toBe("GB");
    expect(localeToCountryCode("jw")).toBe("ID");
    expect(localeToCountryCode("xx")).toBeNull();
    expect(localeFlag("id")).toBe("🇮🇩");
    expect(localeFlag("en")).toBe("🇺🇸");
    expect(localeFlag("en-GB")).toBe("🇬🇧");
    expect(localeFlag("xx")).toBe("");
    expect(countryCodeToFlagEmoji("ID")).toBe("🇮🇩");
    expect(countryCodeToFlagEmoji("SG")).toBe("🇸🇬");
    expect(countryCodeToFlagEmoji("USA")).toBe("");
    expect(countryCodeToFlagEmoji("1D")).toBe("");
  });
});

describe("locale routing", () => {
  const enabled = ["id", "en"];

  test("prefix_optional strips /id/ and /en/, unknown prefixes 404", () => {
    expect(resolveLocalePrefix("/id/archive/stories", enabled, "id")).toEqual({
      locale: "id",
      strippedPath: "/archive/stories",
      unknownLocale: false,
      enabledLocales: ["id", "en"],
    });
    expect(resolveLocalePrefix("/en/search?q=x", enabled, "id").locale).toBe("en");
    expect(resolveLocalePrefix("/archive/stories", enabled, "id")).toMatchObject({
      locale: "id",
      strippedPath: "/archive/stories",
      unknownLocale: false,
    });
    expect(resolveLocalePrefix("/fr/archive", enabled, "id").unknownLocale).toBe(true);
    expect(resolveLocalePrefix("/", enabled, "id")).toMatchObject({ locale: "id", strippedPath: "/" });
  });

  test("cookie_header reads the locale cookie", () => {
    expect(resolveLocaleFromCookie("locale=en; other=1", enabled, "id")).toBe("en");
    expect(resolveLocaleFromCookie("alumnigrad_locale=id", enabled, "id")).toBe("id");
    expect(resolveLocaleFromCookie("locale=fr", enabled, "id")).toBe("id");
    expect(resolveLocaleFromCookie(undefined, enabled, "id")).toBe("id");
    expect(resolveLocaleFromCookie("", enabled, "id")).toBe("id");
  });

  test("Accept-Language honours q weights and region tags", () => {
    expect(resolveLocaleFromAcceptLanguage("en-US,en;q=0.9,id;q=0.8", enabled, "id")).toBe("en");
    expect(resolveLocaleFromAcceptLanguage("id-ID,id;q=0.9", enabled, "id")).toBe("id");
    expect(resolveLocaleFromAcceptLanguage("fr-FR,fr;q=0.9", enabled, "id")).toBe("id");
    expect(resolveLocaleFromAcceptLanguage(undefined, enabled, "id")).toBe("id");
  });

  test("settings win over the theme manifest for enabled locales", () => {
    const theme = { manifest: { defaultLocale: "en", supportedLocales: ["en"] } } as never;
    const site = { defaultLocale: "id", enabledLocales: ["id", "en"], siteLanguage: "en" } as never;
    expect(enabledLocalesFor(theme, site)).toEqual(["id", "en"]);
  });
});

describe("Handlebars runtime: __ / _n / _x / date_format / seo_head / locale_flag", () => {
  const ctx: ThemeContext = {
    site: {
      name: "Owl Graduation",
      short: "OG",
      tagline: "t",
      url: "https://alumni.owlgraduation.example",
      lang: "id",
      timezone: "Asia/Jakarta",
      locales: ["id", "en"],
      enabledLocales: ["id", "en"],
      year: 2026,
      navigation: [],
      modules: {},
    },
    locale: "id",
    theme: { policy: "all_enabled", default: "system" },
    seo: { title: "T", description: "d", path: "/archive/stories", type: "website" },
  };
  const runtime = createThemeRuntime({
    templates: {
      index: `{{__ "Search"}}|{{_n "{{count}} result" "{{count}} results" count=3}}|{{_x "Join" "verb"}}|{{date_format "${INSTANT}" "HH:mm z" timeZone="Asia/Jakarta"}}|{{locale_flag "id"}}|{{#if (eq site.lang "id")}}ID{{/if}}`,
      singular: `{{{seo_head}}}`,
    },
    partials: {},
    assetUrl: (p) => `/assets/${p}`,
    config: {},
    locale: "id",
    defaultLocale: "id",
    dictionaries: { core: coreId as never, theme: themeId as never },
  });

  test("renders translated helpers with the id bundles", () => {
    const { html } = runtime.render("index", ctx);
    expect(html).toContain("Cari");
    expect(html).toContain("3 hasil");
    expect(html).toContain("Gabung");
    expect(html).toContain("18:05 WIB");
    expect(html).toContain("🇮🇩");
    expect(html).toContain("ID");
  });

  test("seo_head emits hreflang alternates and og:locale", () => {
    const { html } = runtime.render("singular", ctx);
    expect(html).toContain('hreflang="id"');
    expect(html).toContain('hreflang="en"');
    expect(html).toContain("https://alumni.owlgraduation.example/id/archive/stories");
    expect(html).toContain('content="id_ID"');
    expect(html).toContain("og:locale:alternate");
    expect(html).toContain('hreflang="x-default"');
  });

  test("og locale tags and hreflang hrefs", () => {
    expect(ogLocaleTag("id")).toBe("id_ID");
    expect(ogLocaleTag("en")).toBe("en_US");
    expect(hreflangHref("https://alumni.owlgraduation.example", "en", "/archive/stories")).toBe(
      "https://alumni.owlgraduation.example/en/archive/stories",
    );
  });
});

describe("translation reset semantics (mockup i18n helpers)", () => {
  const overrides = { Hello: { id: "Halo admin", en: "Howdy" }, Bye: { id: "Dadah" } };

  test("reset per-row drops one locale or the whole key, without mutating", () => {
    const one = resetTranslation(overrides, "Hello", "en");
    expect(one).toEqual({ Hello: { id: "Halo admin" }, Bye: { id: "Dadah" } });
    expect(overrides.Hello?.en).toBe("Howdy");
    const all = resetTranslation(overrides, "Hello");
    expect(all).toEqual({ Bye: { id: "Dadah" } });
    expect(resetTranslation(overrides, "Missing")).toBe(overrides);
  });

  test("reset all clears every override", () => {
    expect(resetAllTranslations(overrides)).toEqual({});
  });

  test("a row with a bundle default can be reset; a row without one cannot", () => {
    expect(hasTranslationDefault({ id: "Halo", en: "" })).toBe(true);
    expect(hasTranslationDefault({ id: "", en: "" })).toBe(false);
  });

  test("status, effective value and filtering honour overrides", () => {
    const entry = {
      sourceKey: "Hello",
      context: "",
      template: "index.hbs",
      domain: "theme" as const,
      helper: "__" as const,
      id: "Halo",
      en: "Hello",
    };
    expect(translationStatus(entry, overrides)).toBe("Overridden");
    expect(effectiveTranslation(entry, "id", overrides)).toBe("Halo admin");
    expect(effectiveTranslation(entry, "en", {})).toBe("Hello");
    expect(filterTranslations([entry], "overridden", "", overrides)).toHaveLength(1);
    expect(filterTranslations([entry], "untranslated", "", overrides)).toHaveLength(0);
    expect(isValidLocaleCode("id")).toBe(true);
    expect(isValidLocaleCode("id-ID")).toBe(false);
    expect(isValidLocaleCode("ID")).toBe(false);
  });
});

describe("Indonesian (id) bundles are complete", () => {
  test("every core en key has a non-empty id translation", () => {
    const enKeys = Object.keys(coreEn);
    expect(enKeys.length).toBeGreaterThan(0);
    const missing = enKeys.filter((k) => !(k in coreId) || coreId[k as keyof typeof coreId].trim() === "");
    expect(missing).toEqual([]);
    expect(Object.keys(coreId).length).toBe(enKeys.length);
  });

  test("key Indonesian translations read naturally", () => {
    expect(coreId.Search).toBe("Cari");
    expect(coreId["Page not found"]).toBe("Halaman tidak ditemukan");
    expect(coreId["Welcome back, {{name}}"]).toBe("Selamat datang kembali, {{name}}");
    expect(coreId["Stay connected to {{short}} — wherever your career takes you."]).toContain(
      "Tetap terhubung",
    );
    expect(coreId["{{count}} result for '{{query}}'"]).toBe("{{count}} hasil untuk '{{query}}'");
    expect(coreId["{{count}} results for '{{query}}'"]).toBe("{{count}} hasil untuk '{{query}}'");
    expect(coreId["We'll be right back"]).toBe("Kami segera kembali");
    expect(coreId["Register as member"]).toBe("Daftar sebagai anggota");
  });

  test("plural _n renders Indonesian (no inflection) via the translator", () => {
    const t = createTranslator({
      locale: "id",
      defaultLocale: "id",
      coreBundle: coreId as never,
      themeBundle: themeId as never,
    });
    expect(t.translatePlural("{{count}} result", "{{count}} results", 1)).toBe("1 hasil");
    expect(t.translatePlural("{{count}} result", "{{count}} results", 5)).toBe("5 hasil");
    expect(
      t.translatePlural("{{count}} result for '{{query}}'", "{{count}} results for '{{query}}'", 2, {
        query: "wisuda",
      }),
    ).toBe("2 hasil untuk 'wisuda'");
    expect(t.translate("Search")).toBe("Cari");
  });

  test("every scanned theme key has an id translation in the theme or core bundle", () => {
    const scanned = scanThemeStrings({ ...TEMPLATE_SOURCES, ...PARTIAL_SOURCES });
    expect(scanned.length).toBeGreaterThan(50);
    const missing = scanned.filter((k) => {
      const ctxKey = k.context ? `${k.context}␄${k.sourceKey}` : k.sourceKey;
      const inTheme = ctxKey in themeId || k.sourceKey in themeId;
      const inCore = ctxKey in coreId || k.sourceKey in coreId;
      const pluralOk =
        k.helper !== "_n" || k.plural === undefined || k.plural in themeId || k.plural in coreId;
      return !(inTheme || inCore) || !pluralOk;
    });
    expect(missing).toEqual([]);
    const themeMissing = scanned.filter((k) => !(k.sourceKey in themeId) && !(k.sourceKey in coreId));
    expect(themeMissing).toEqual([]);
    // The theme bundle itself is self-contained for the theme's own strings.
    const themeOnlyMissing = scanned.filter((k) => !(k.sourceKey in themeId));
    expect(themeOnlyMissing).toEqual([]);
  });

  test("an id key missing from the id bundle falls back to en, then the raw key", () => {
    const t = createTranslator({
      locale: "id",
      defaultLocale: "en",
      coreBundle: { id: {}, en: { OnlyEn: "English only" } },
    });
    expect(t.translate("OnlyEn")).toBe("English only");
    expect(t.translate("Nowhere at all")).toBe("Nowhere at all");
  });

  test("theme id bundle is complete and non-empty", () => {
    expect(Object.keys(themeId).length).toBe(Object.keys(themeEn).length);
    const empty = Object.entries(themeId).filter(([, v]) => v.trim() === "");
    expect(empty).toEqual([]);
    expect(themeId.Search).toBe("Cari");
    expect(themeId["Page not found"]).toBe("Halaman tidak ditemukan");
  });
});
