/**
 * Client + themes + i18n quality gate (Worker D).
 *
 * Covers the production client (`src/client/`), the mockup pagination /
 * detail-route helpers, the locale → flag mapping, the Figma theme tokens,
 * and — critically for the id follow-up — that every Indonesian string the
 * UI renders actually exists: no `id` page may fall back to English because
 * an `id` key is empty.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pagination, paginate } from "../mockup/src/components/ui";
import { articles } from "../mockup/src/lib/fixtures";
import {
  effectiveTranslation,
  filterTranslations,
  hasTranslationDefault,
  resetAllTranslations,
  resetTranslation,
  scanThemeStrings,
  translationStatus,
} from "../mockup/src/lib/i18n";
import { TEMPLATE_SOURCES } from "../mockup/src/lib/theme-engine";
import { SEED_TRANSLATIONS } from "../mockup/src/pages/panel/Translations";
import { routeLocale, routePublic } from "../mockup/src/pages/public/ThemePreview";
import { CLIENT_LOCALES, LOCALIZATION_SECTIONS, resolveClientRoute } from "../src/client/App";
import { formatDate, formatDateTime, timezoneLabel } from "../src/client/lib/format";
import { planResize, targetDimensions } from "../src/client/lib/image-resizer";
import { buildRpcPayload, callRpc, parseRpcResponse, RpcError } from "../src/client/lib/rpc";
import { clientChannelName, useClientStore } from "../src/client/lib/store";
import { countryCodeToFlagEmoji, localeFlag, localeToCountryCode } from "../src/shared/i18n";

const ROOT = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

describe("JSON-RPC client", () => {
  test("buildRpcPayload accepts categorized methods and rejects the rest", () => {
    expect(buildRpcPayload("article.save", { id: "x" }).method).toBe("article.save");
    expect(() => buildRpcPayload("articleSave")).toThrow(/Invalid RPC method/);
    expect(() => buildRpcPayload("Article.save")).toThrow(/Invalid RPC method/);
  });

  test("parseRpcResponse returns results and raises RpcError on errors", () => {
    expect(parseRpcResponse({ jsonrpc: "2.0", result: { ok: true }, id: 1 }, 1)).toEqual({ ok: true });
    expect(() =>
      parseRpcResponse({ jsonrpc: "2.0", error: { code: -32001, message: "no" }, id: 1 }, 1),
    ).toThrow(RpcError);
    expect(() => parseRpcResponse({ jsonrpc: "2.0", result: 1, id: 2 }, 1)).toThrow(/id mismatch/);
    expect(() => parseRpcResponse({ nope: true }, 1)).toThrow(/Malformed/);
  });

  test("callRpc posts JSON-RPC with the CSRF header and unwraps the result", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const stub = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      const body = JSON.parse(String(init.body)) as { id: number };
      return new Response(JSON.stringify({ jsonrpc: "2.0", result: { ok: true }, id: body.id }), {
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const result = await callRpc<{ ok: boolean }>("article.list", {}, "csrf-123", stub);
    expect(result).toEqual({ ok: true });
    const body = JSON.parse(String(seen[0]?.init.body)) as { jsonrpc: string; method: string; id: number };
    expect(body.jsonrpc).toBe("2.0");
    expect(body.method).toBe("article.list");
    const headers = seen[0]?.init.headers as Record<string, string> | undefined;
    expect(headers?.["x-csrf-token"]).toBe("csrf-123");
    expect(seen[0]?.url).toBe("/api/rpc");
  });
});

describe("client date formatting", () => {
  test("formats in Asia/Jakarta with a timezone label", () => {
    const out = formatDateTime("2026-12-01T08:30:00.000Z", { defaultTimezone: "Asia/Jakarta" });
    expect(out).toContain("1 Des 2026");
    expect(out).toContain("WIB");
    expect(formatDateTime("not-a-date")).toBe("—");
    expect(formatDateTime(null)).toBe("—");
  });

  test("user override wins over the institutional default", () => {
    const jakarta = formatDate("2026-12-01T08:30:00.000Z", { defaultTimezone: "Asia/Jakarta" });
    const london = formatDate(
      "2026-12-01T08:30:00.000Z",
      {
        userTimezone: "Europe/London",
        defaultTimezone: "Asia/Jakarta",
      },
      "en-GB",
    );
    expect(jakarta).toContain("1 Des 2026");
    expect(london).toContain("1 Dec 2026");
    expect(timezoneLabel("Asia/Jakarta")).toContain("UTC+07:00");
  });
});

describe("client image resizer", () => {
  test("targetDimensions never upscales and preserves aspect", () => {
    expect(targetDimensions(400, 300)).toEqual([400, 300]);
    expect(targetDimensions(1920, 1080)).toEqual([960, 540]);
    expect(targetDimensions(800, 1600)).toEqual([480, 960]);
  });

  test("planResize only resizes article images", () => {
    expect(planResize({ type: "image/jpeg", size: 100 }, "article").resize).toBe(true);
    expect(planResize({ type: "image/jpeg", size: 100 }, "certificate").resize).toBe(false);
    expect(planResize({ type: "image/jpeg", size: 100 }, "document").resize).toBe(false);
    expect(planResize({ type: "application/pdf", size: 100 }, "article").resize).toBe(false);
    expect(planResize({ type: "image/svg+xml", size: 100 }, "article").resize).toBe(false);
  });
});

describe("client store + routing", () => {
  test("channel name is alumnigrad:<BUILD_ID>", () => {
    expect(clientChannelName("0.1.0-abcdef")).toBe("alumnigrad:0.1.0-abcdef");
  });

  test("setSession / toggleModule / setLocale update the store", () => {
    const s = useClientStore.getState();
    s.setSession({ id: "u1", scope: "users", displayName: "A", login: "a@x.id", roles: [] }, "csrf");
    expect(useClientStore.getState().account?.scope).toBe("users");
    expect(useClientStore.getState().ready).toBe(true);
    const before = useClientStore.getState().modules.forum;
    s.toggleModule("forum");
    expect(useClientStore.getState().modules.forum).toBe(!before);
    s.setLocale({ locale: "id" });
    expect(useClientStore.getState().locale.locale).toBe("id");
    s.setSession(null, null);
    expect(useClientStore.getState().account).toBeNull();
  });

  test("resolveClientRoute splits panel, portal and public paths", () => {
    expect(resolveClientRoute("/dashboard/articles", "dashboard")).toEqual({
      area: "panel",
      rel: "/articles",
    });
    expect(resolveClientRoute("/portal/tickets", "dashboard")).toEqual({ area: "portal", rel: "/tickets" });
    expect(resolveClientRoute("/", "dashboard")).toEqual({ area: "public", rel: "/" });
    expect(resolveClientRoute("/other/articles", "dashboard")).toEqual({
      area: "public",
      rel: "/other/articles",
    });
  });

  test("client nav has a Localization group with Translations + Timezone", () => {
    expect(LOCALIZATION_SECTIONS.map((s) => s.path)).toEqual(["/translations", "/timezone"]);
    expect(CLIENT_LOCALES).toEqual(["id", "en"]);
  });

  test("Pagination is exported from the UI kit", () => {
    expect(typeof Pagination).toBe("function");
  });
});

describe("mockup pagination", () => {
  test("paginate clamps pages and slices items", () => {
    const items = [1, 2, 3, 4, 5, 6, 7];
    expect(paginate(items, 1, 3)).toEqual({ items: [1, 2, 3], page: 1, pages: 3, total: 7 });
    expect(paginate(items, 3, 3)).toEqual({ items: [7], page: 3, pages: 3, total: 7 });
    expect(paginate(items, 99, 3).page).toBe(3);
    expect(paginate(items, 0, 3).page).toBe(1);
    expect(paginate([], 1, 10)).toEqual({ items: [], page: 1, pages: 1, total: 0 });
  });
});

describe("locale → flag mapping (ISO 639-1 → ISO 3166-1)", () => {
  test("id maps to ID / 🇮🇩 and en maps to US / 🇺🇸", () => {
    expect(localeToCountryCode("id")).toBe("ID");
    expect(localeFlag("id")).toBe("🇮🇩");
    expect(localeToCountryCode("en")).toBe("US");
    expect(localeFlag("en")).toBe("🇺🇸");
    expect(localeToCountryCode("jw")).toBe("ID");
    expect(localeToCountryCode("en-GB")).toBe("GB");
    expect(localeFlag("en-GB")).toBe("🇬🇧");
  });

  test("unknown locales have no flag, invalid country codes render empty", () => {
    expect(localeToCountryCode("xx")).toBeNull();
    expect(localeFlag("xx")).toBe("");
    expect(countryCodeToFlagEmoji("ID")).toBe("🇮🇩");
    expect(countryCodeToFlagEmoji("x")).toBe("");
    expect(countryCodeToFlagEmoji("USA")).toBe("");
  });
});

describe("translation helpers (mockup i18n)", () => {
  const entry = {
    sourceKey: "Hello",
    context: "x",
    template: "index.hbs",
    domain: "theme" as const,
    helper: "__" as const,
    id: "Halo",
    en: "Hello",
  };
  test("status is Overridden when an override exists, Translated when both bundles are filled", () => {
    expect(translationStatus(entry, {})).toBe("Translated");
    expect(translationStatus(entry, { Hello: { id: "Hai" } })).toBe("Overridden");
    expect(translationStatus({ ...entry, id: "" }, {})).toBe("Untranslated");
  });

  test("effectiveTranslation prefers the DB override over the bundle", () => {
    expect(effectiveTranslation(entry, "id", {})).toBe("Halo");
    expect(effectiveTranslation(entry, "id", { Hello: { id: "Hai" } })).toBe("Hai");
  });

  test("reset deletes the override so the bundle default renders again", () => {
    const overrides = { Hello: { id: "Hai", en: "Hi" }, Other: { id: "Lain" } };
    expect(resetTranslation(overrides, "Hello", "id")).toEqual({
      Hello: { en: "Hi" },
      Other: { id: "Lain" },
    });
    expect(resetTranslation(overrides, "Hello")).toEqual({ Other: { id: "Lain" } });
    expect(resetAllTranslations(overrides)).toEqual({});
    expect(hasTranslationDefault(entry)).toBe(true);
    expect(hasTranslationDefault({ ...entry, id: "", en: "" })).toBe(false);
  });

  test("filterTranslations honors All / Untranslated / Overridden", () => {
    const rows = filterTranslations(
      [entry, { ...entry, sourceKey: "Missing", id: "" }],
      "untranslated",
      "",
      {},
    );
    expect(rows.map((r) => r.sourceKey)).toEqual(["Missing"]);
    expect(filterTranslations([entry], "overridden", "", { Hello: { en: "Hi" } }).length).toBe(1);
  });

  test("scanThemeStrings finds gettext calls in the bundled templates", () => {
    const keys = scanThemeStrings(TEMPLATE_SOURCES);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.some((k) => k.helper === "__")).toBe(true);
    expect(keys.every((k) => k.sourceKey.length > 0 && k.template.endsWith(".hbs"))).toBe(true);
  });
});

describe("Indonesian (id) translations", () => {
  test("every seed translation has a non-empty id value (no English fallback)", () => {
    const empty = SEED_TRANSLATIONS.filter((e) => e.id.trim() === "");
    expect(empty).toEqual([]);
    const emptyEn = SEED_TRANSLATIONS.filter((e) => e.en.trim() === "");
    expect(emptyEn).toEqual([]);
  });

  test("the five previously-empty id keys now have Indonesian values", () => {
    const byKey = Object.fromEntries(SEED_TRANSLATIONS.map((e) => [e.sourceKey, e.id]));
    expect(byKey["Browse events"]).toBe("Jelajahi acara");
    expect(byKey["All events"]).toBe("Semua acara");
    expect(byKey["Related stories"]).toBe("Cerita terkait");
    expect(byKey["No upcoming events yet. Check back soon."]).toBe(
      "Belum ada acara mendatang. Silakan kembali lagi.",
    );
    expect(byKey["Member portal"]).toBe("Portal anggota");
  });

  test("core + theme id bundles cover every gettext key used in .hbs", () => {
    const coreId = JSON.parse(read("locales/id.json")) as Record<string, string>;
    const coreEn = JSON.parse(read("locales/en.json")) as Record<string, string>;
    const themeId = JSON.parse(read("themes/default/locales/id.json")) as Record<string, string>;
    const themeEn = JSON.parse(read("themes/default/locales/en.json")) as Record<string, string>;
    expect(Object.keys(coreId).sort()).toEqual(Object.keys(coreEn).sort());
    expect(Object.keys(themeId).sort()).toEqual(Object.keys(themeEn).sort());
    expect(Object.values(coreId).every((v) => v.trim() !== "")).toBe(true);
    expect(Object.values(themeId).every((v) => v.trim() !== "")).toBe(true);
    const scanned = scanThemeStrings(TEMPLATE_SOURCES);
    for (const k of scanned) {
      expect(k.sourceKey in coreId || k.sourceKey in themeId, `id bundle missing: ${k.sourceKey}`).toBe(true);
      expect(k.sourceKey in coreEn || k.sourceKey in themeEn, `en bundle missing: ${k.sourceKey}`).toBe(true);
    }
  });

  test("routeLocale reads the /id and /en prefixes", () => {
    expect(routeLocale({ path: "/id/events", query: new URLSearchParams() })).toBe("id");
    expect(routeLocale({ path: "/en/search", query: new URLSearchParams() })).toBe("en");
    expect(routeLocale({ path: "/events", query: new URLSearchParams() })).toBeNull();
  });

  test("routePublic strips the locale prefix instead of 404ing", () => {
    const res = routePublic({ path: "/id/events", query: new URLSearchParams() }, articles, false);
    expect(res.view).toBe("events");
    const home = routePublic({ path: "/id", query: new URLSearchParams() }, articles, false);
    expect(home.view).toBe("index");
  });

  test("routePublic can preview the required landing template", () => {
    const landing = routePublic(
      {
        path: "/page/about-the-alumni-association",
        query: new URLSearchParams("view=landing"),
      },
      articles,
      false,
    );
    expect(landing.view).toBe("landing");
    expect(landing.data.landing).toBeDefined();
  });
});

describe("theme CSS tokens (Figma)", () => {
  const css = read("themes/default/assets/css/theme.css");
  test("brand, status, radius and breakpoint tokens exist", () => {
    for (const token of [
      "--brand-500: #3b66f5",
      "--brand-50",
      "--brand-600",
      "--color-success",
      "--color-danger",
      "--radius-md: 8px",
      "--radius: 12px",
    ]) {
      expect(css).toContain(token);
    }
    for (const bp of ["1280px", "1024px", "768px", "640px"]) {
      expect(css).toContain(`max-width: ${bp}`);
    }
  });

  test("hero-image and locale-switcher styles exist", () => {
    expect(css).toContain(".hero-image");
    expect(css).toContain("background-size: cover");
    expect(css).toContain(".locale-switch");
  });
});
