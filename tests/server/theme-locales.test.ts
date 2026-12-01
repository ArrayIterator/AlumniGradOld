/**
 * Theme locale bundles: `theme.json` ships snake_case keys
 * (`default_locale`, `supported_locales`) while the loader reads camelCase.
 * Before the fix the loader silently fell back to `["id"]`, so the `en`
 * dictionaries were never loaded and every `/en/` page rendered `{{__}}`
 * strings in Indonesian. Every test exercises real behaviour: the manifest
 * mapping directly, and the rendered homepage over HTTP on a local boot.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { normalizeThemeManifest } from "../../src/server/http/theme-loader";
import { bootApp } from "./helpers";

describe("normalizeThemeManifest", () => {
  test("maps the snake_case keys shipped in theme.json", () => {
    const manifest = normalizeThemeManifest({
      name: "AlumniGrad Default",
      slug: "default",
      version: "1.0.0",
      author: "AlumniGrad",
      engine: "handlebars",
      text_domain: "alumnigrad",
      default_locale: "id",
      supported_locales: ["id", "en"],
      templates: { required: [], optional: [] },
      config: {},
    });
    expect(manifest.defaultLocale).toBe("id");
    expect(manifest.supportedLocales).toEqual(["id", "en"]);
    expect(manifest.textDomain).toBe("alumnigrad");
    expect(manifest.name).toBe("AlumniGrad Default");
  });

  test("keeps camelCase input working and ignores non-string values", () => {
    const manifest = normalizeThemeManifest({
      name: "x",
      slug: "x",
      version: "1.0.0",
      author: "x",
      engine: "handlebars",
      defaultLocale: "en",
      supportedLocales: ["en", "id"],
      default_locale: 42,
      supported_locales: "not-an-array",
      templates: { required: [], optional: [] },
      config: {},
    });
    expect(manifest.defaultLocale).toBe("en");
    expect(manifest.supportedLocales).toEqual(["en", "id"]);
  });
});

describe("theme locale rendering", () => {
  let app: Awaited<ReturnType<typeof bootApp>>;

  beforeAll(async () => {
    app = await bootApp();
  });

  test("homepage renders Indonesian by default and English under /en/", async () => {
    const id = await app.get("/");
    expect(id.status).toBe(200);
    const idHtml = await id.text();
    expect(idHtml).toContain("Cerita terbaru");

    const en = await app.get("/en/");
    expect(en.status).toBe(200);
    const enHtml = await en.text();
    expect(enHtml).toContain("Latest stories");
    expect(enHtml).not.toContain("Cerita terbaru");
  });
});
