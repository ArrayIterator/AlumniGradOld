/**
 * Branding: the demo institution is "Alumni Grad" (short "OG"), the theme
 * itself is neutrally named "AlumniGrad Default", and the site logo is a
 * dynamic setting (`siteLogoUrl`) rendered by the theme header/footer — a logo
 * image when set, the text brand-mark when cleared.
 *
 * Guard test: no user-facing NIT / Nusantara string may remain in the seed
 * defaults, theme metadata/locales or server sources this rebrand owns. Core
 * `locales/en.json` + `locales/id.json` and `src/client/` are intentionally
 * NOT scanned here: a sibling login-UI change owns those files right now
 * (verified clean of NIT strings at the time of this commit; the coordinator
 * re-applies the scan once that work lands). `mockup/` (the frozen Phase 0
 * prototype, not served by the app) and `dist/` (generated build output)
 * are out of scope too.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS, validateSettingsPatch } from "../../src/shared/settings";
import { bootApp } from "./helpers";

const ROOT = join(import.meta.dir, "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** Source files this rebrand owns; none may mention the old institution. */
const OWNED_FILES = [
  "src/shared/settings.ts",
  "src/server/db/seed.ts",
  "src/server/providers/geocoding.ts",
  "src/server/content/certificates.ts",
  "themes/default/theme.json",
  "themes/default/locales/en.json",
  "themes/default/locales/id.json",
  "themes/default/assets/css/theme.css",
  "themes/default/assets/img/logo.svg",
];
describe("branding", () => {
  test("fresh-install defaults use the Alumni Grad identity and neutral theme name", async () => {
    expect(DEFAULT_SETTINGS.siteName).toBe("Alumni Grad");
    expect(DEFAULT_SETTINGS.siteShortName).toBe("OG");
    expect(DEFAULT_SETTINGS.siteLogoUrl).toBe("/assets/themes/default/img/logo.svg");

    const theme = JSON.parse(read("themes/default/theme.json")) as { name: string; slug: string };
    expect(theme.name).toBe("AlumniGrad Default");
    expect(theme.slug).toBe("default");

    const app = await bootApp();
    try {
      expect(app.site.siteName).toBe("Alumni Grad");
      expect(app.site.siteShortName).toBe("OG");
      expect(app.site.siteLogoUrl).toBe(DEFAULT_SETTINGS.siteLogoUrl);
    } finally {
      await app.db.close();
    }
  });

  test("siteLogoUrl accepts supported logo locations and rejects unsafe protocols", () => {
    for (const siteLogoUrl of [
      "",
      "/attachments/pub/2026/12/01/images/brand.svg",
      "/assets/themes/default/img/logo.svg",
      "https://cdn.example.org/brand.svg",
    ]) {
      const result = validateSettingsPatch({ siteLogoUrl });
      expect(result.errors.siteLogoUrl).toBeUndefined();
      expect(result.patch.siteLogoUrl).toBe(siteLogoUrl);
    }

    expect(validateSettingsPatch({ siteLogoUrl: "javascript:alert(1)" }).errors.siteLogoUrl).toBeDefined();
  });

  test("renders the configured logo in the public header and footer", async () => {
    const app = await bootApp();
    try {
      const response = await app.get("/");
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(`src="${DEFAULT_SETTINGS.siteLogoUrl}"`);
      expect(html.match(/class="brand-logo"/g)).toHaveLength(2);
      expect(html).toContain('alt="Alumni Grad"');
      expect(html).not.toContain('class="brand-mark"');
    } finally {
      await app.db.close();
    }
  });

  test("logo setting changes render immediately and clearing it restores the text mark", async () => {
    const app = await bootApp();
    try {
      const customLogo = "/attachments/pub/2026/12/01/images/custom-brand.svg";
      const customPatch = validateSettingsPatch({ siteLogoUrl: customLogo });
      expect(customPatch.errors).toEqual({});
      await app.settings.update(customPatch.patch, null);

      const customResponse = await app.get("/");
      expect(customResponse.status).toBe(200);
      const customHtml = await customResponse.text();
      const customHeader = /<header\b[\s\S]*?<\/header>/.exec(customHtml)?.[0] ?? "";
      expect(customHeader).toContain('class="brand-logo"');
      expect(customHeader).toContain(`src="${customLogo}"`);

      const clearedPatch = validateSettingsPatch({ siteLogoUrl: "" });
      expect(clearedPatch.errors).toEqual({});
      await app.settings.update(clearedPatch.patch, null);

      const clearedResponse = await app.get("/");
      expect(clearedResponse.status).toBe(200);
      const clearedHtml = await clearedResponse.text();
      const clearedHeader = /<header\b[\s\S]*?<\/header>/.exec(clearedHtml)?.[0] ?? "";
      expect(clearedHeader).not.toContain('class="brand-logo"');
      expect(clearedHeader).toContain('<span class="brand-mark">OG</span>');
      expect(clearedHtml).toContain('class="brand-text">Alumni Grad');
    } finally {
      await app.db.close();
    }
  });

  test("owned branding sources contain no legacy institution name", () => {
    const legacyInstitutionName = /\b(?:NIT|Nusantara)\b|nit\.ac\.id/i;
    for (const file of OWNED_FILES) {
      expect(read(file)).not.toMatch(legacyInstitutionName);
    }
  });
});
