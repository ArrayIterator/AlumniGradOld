/**
 * Integration: public theme runtime + translator + i18n bundles + client SSR
 * shell, end to end (Worker D).
 *
 * Proves the whole chain a real visitor hits: route → theme view → `{{__}}`
 * in the active locale → paginated lists → locale switcher with flags — and
 * that the `id` locale renders Indonesian everywhere its bundle has a value.
 */
import { describe, expect, test } from "bun:test";
import coreEn from "../locales/en.json";
import coreId from "../locales/id.json";
import { agendas, articles, events } from "../mockup/src/lib/fixtures";
import {
  type PreviewContext,
  renderView,
  TEMPLATE_SOURCES,
  type TemplateName,
} from "../mockup/src/lib/theme-engine";
import { routePublic } from "../mockup/src/pages/public/ThemePreview";
import { renderClientShell } from "../src/client/ssr.tsx";
import { localeFlag } from "../src/shared/i18n";
import { createTranslator } from "../src/shared/theme";
import themeEn from "../themes/default/locales/en.json";
import themeId from "../themes/default/locales/id.json";

/** Every template is available (no fallback simulation in these tests). */
const ALL_TEMPLATES = new Set(Object.keys(TEMPLATE_SOURCES) as TemplateName[]);

function context(locale: "id" | "en", path = "/"): PreviewContext {
  return {
    site: {
      name: "Alumni Association",
      short: "Alumni",
      tagline: "Stay connected",
      url: "https://alumni.example.id",
      lang: locale,
      locales: ["id", "en"],
      enabledLocales: ["id", "en"],
      year: 2026,
      navigation: [
        { label: "Stories", url: "/category/stories", active: false },
        { label: "Events", url: "/events", active: false },
      ],
      modules: { forum: true, careers: true, commerce: true, agenda: true, events: true },
    },
    locale,
    theme: { policy: "system", default: "default" },
    seo: { title: "Home", description: "Alumni", path, type: "WebPage" },
  };
}

describe("theme translator (layered resolution)", () => {
  test("resolves theme bundle, then core bundle, then the source key", () => {
    const t = createTranslator({
      locale: "id",
      defaultLocale: "id",
      themeBundle: { id: themeId as Record<string, string>, en: themeEn as Record<string, string> },
      coreBundle: { id: coreId as Record<string, string>, en: coreEn as Record<string, string> },
    });
    expect(t.translate("All events")).toBe("Semua acara");
    expect(t.translate("Member portal")).toBe("Portal anggota");
    expect(t.translate("Welcome back, {{name}}", { name: "Ayu" })).toBe("Selamat datang kembali, Ayu");
    expect(t.translate("definitely not a key")).toBe("definitely not a key");
  });

  test("DB overrides win over bundles; en can be overridden too", () => {
    const t = createTranslator({
      locale: "en",
      defaultLocale: "id",
      themeBundle: { id: themeId as Record<string, string>, en: themeEn as Record<string, string> },
      coreBundle: { id: coreId as Record<string, string>, en: coreEn as Record<string, string> },
      dbOverrides: { en: { "All events": "Every event, ever" } },
    });
    expect(t.translate("All events")).toBe("Every event, ever");
    expect(t.translate("Browse events")).toBe("Browse events");
  });

  test("plural helper picks the singular/plural form per count", () => {
    const t = createTranslator({
      locale: "id",
      defaultLocale: "id",
      themeBundle: { id: themeId as Record<string, string>, en: themeEn as Record<string, string> },
      coreBundle: { id: coreId as Record<string, string>, en: coreEn as Record<string, string> },
    });
    expect(t.translatePlural("{{count}} result", "{{count}} results", 1, { count: 1 })).toBe("1 hasil");
    expect(t.translatePlural("{{count}} result", "{{count}} results", 3, { count: 3 })).toBe("3 hasil");
  });
});

describe("public theme renders in id", () => {
  test("index renders Indonesian hero copy and a flag locale switcher", () => {
    const result = routePublic({ path: "/id", query: new URLSearchParams() }, articles, false);
    const { html } = renderView(result.view, { ...context("id", "/"), ...result.data }, ALL_TEMPLATES);
    // Every `{{__}}` UI string renders Indonesian; the raw `site.tagline`
    // pill stays in its authored language (content, not a UI bundle key).
    expect(html).toContain("<h1>Tetap terhubung dengan Alumni");
    expect(html).toContain("Jelajahi acara");
    expect(html).toContain("Daftar sebagai anggota");
    expect(html).toContain("🇮🇩");
    expect(html).toContain("🇺🇸");
  });

  test("index renders English when the locale is en", () => {
    const result = routePublic({ path: "/en", query: new URLSearchParams() }, articles, false);
    const { html } = renderView(result.view, { ...context("en", "/"), ...result.data }, ALL_TEMPLATES);
    expect(html).toContain("Stay connected");
  });

  test("events list carries pagination data and renders it", () => {
    const result = routePublic({ path: "/events", query: new URLSearchParams("page=1") }, articles, false);
    expect(result.view).toBe("events");
    expect(result.data.pagination).toMatchObject({ page: 1, base: "/events" });
    const { html } = renderView(result.view, { ...context("id", "/events"), ...result.data }, ALL_TEMPLATES);
    expect(html).toContain("<h1>Acara</h1>");
    expect(html).toContain("Pertemuan &amp; program");
    expect(html).toContain("Gratis");
  });

  test("search + agenda routes paginate", () => {
    const search = routePublic(
      { path: "/search", query: new URLSearchParams("q=alumni&page=1") },
      articles,
      false,
    );
    expect(search.view).toBe("search");
    expect(search.data.pagination).toMatchObject({ page: 1, base: "/search" });
    const agenda = routePublic({ path: "/agenda", query: new URLSearchParams("page=1") }, articles, false);
    expect(agenda.view).toBe("agenda");
    expect(agenda.data.pagination).toMatchObject({ page: 1, base: "/agenda" });
    expect(Array.isArray(agenda.data.items)).toBe(true);
    expect(events.length).toBeGreaterThan(0);
    expect(agendas.length).toBeGreaterThan(0);
  });

  test("locale switcher links carry the flag for every enabled locale", () => {
    for (const locale of ["id", "en"] as const) {
      expect(localeFlag(locale)).not.toBe("");
    }
    const result = routePublic({ path: "/", query: new URLSearchParams() }, articles, false);
    const { html } = renderView(result.view, { ...context("id", "/"), ...result.data }, ALL_TEMPLATES);
    expect(html).toContain('hreflang="id"');
    expect(html).toContain('hreflang="en"');
  });
});

describe("client SSR shell", () => {
  test("renderClientShell emits a valid shell with bootstrap + anti-FOUC", () => {
    const html = renderClientShell(
      {
        panelSlug: "dashboard",
        scope: "users",
        defaultLocale: "id",
        defaultTimezone: "Asia/Jakarta",
        siteName: "Alumni",
      },
      "/client/main.js",
    );
    expect(html).toContain('lang="id"');
    expect(html).toContain("/client/main.js");
    expect(html).toContain("window.__ALUMNIGRAD__");
    expect(html).toContain("dashboard");
    expect(html).toContain("Asia/Jakarta");
  });

  test("bootstrap JSON escapes < so it cannot break out of the script tag", () => {
    const html = renderClientShell(
      {
        panelSlug: "dashboard",
        scope: "users",
        defaultLocale: "id",
        defaultTimezone: "Asia/Jakarta",
        siteName: "</script><script>alert(1)</script>",
      },
      "/client/main.js",
    );
    expect(html).not.toContain("</script><script>alert(1)</script>");
    expect(html).toContain("\\u003c/script>");
  });
});
