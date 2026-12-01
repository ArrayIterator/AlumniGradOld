/**
 * Branding: the demo institution is "Owl Graduation" (short "OG"), the theme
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

/** Matches the old institution identity (word-boundary NIT, Nusantara, old domain). */
const OLD_BRAND = /\bNIT\b|Nusantara|nit\.ac\.id/;

describe("branding: Owl Graduation", () => {
  test("seed defaults name the institution Owl Graduation with the owl logo", () => {
    expect(DEFAULT_SETTINGS.siteName).toBe("Owl Graduation");
    expect(DEFAULT_SETTINGS.siteShortName).toBe("OG");
    expect(DEFAULT_SETTINGS.siteLogoUrl).toBe("/assets/themes/default/img/logo.svg");
    // Demo numbers are not institution-specific, so the tagline is unchanged.
    expect(DEFAULT_SETTINGS.siteTagline).toBe("Connecting 48,000 alumni across 62 countries");
  });

  test("no old-institution string remains in the owned seed/theme/server sources", () => {
    for (const file of OWNED_FILES) {
      const hit = OLD_BRAND.exec(read(file));
      expect(hit, `${file} still mentions the old institution: ${hit?.[0]}`).toBeNull();
    }
  });

  test("the theme itself is neutrally named and drops the old founding year", () => {
    const manifest = JSON.parse(read("themes/default/theme.json")) as {
      name: string;
      config: { footer_note: { default: string } };
    };
    expect(manifest.name).toBe("AlumniGrad Default");
    expect(manifest.config.footer_note.default).toBe("Proudly connecting alumni.");
    expect(manifest.config.footer_note.default).not.toContain("1959");
    const themeEn = JSON.parse(read("themes/default/locales/en.json")) as Record<string, string>;
    const themeId = JSON.parse(read("themes/default/locales/id.json")) as Record<string, string>;
    expect(themeEn.footer_note).toBe("Proudly connecting alumni.");
    expect(themeId.footer_note).toBe("Dengan bangga menghubungkan alumni.");
  });

  test("the logo renders in a square (1:1) box that never stretches it", () => {
    // The bundled mark is the square icon crop of the master vector.
    const logo = read("themes/default/assets/img/logo.svg");
    expect(logo).toContain('viewBox="35 75 190 190"');
    // The box itself is square with object-fit so any custom/uploaded logo
    // is fitted inside it (letterboxed) instead of stretched.
    const css = read("themes/default/assets/css/theme.css");
    const brandLogo = /\.brand-logo\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(brandLogo).toContain("width: 36px;");
    expect(brandLogo).toContain("height: 36px;");
    expect(brandLogo).toContain("object-fit: contain;");
    const big = /\.brand\.big \.brand-logo\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(big).toContain("width: 64px;");
    expect(big).toContain("height: 64px;");
  });

  test("the default owl logo is blue: theme-accent fills, no teal remains", () => {
    // Blue recolor of the teal master vector, in the theme accent family
    // (theme.css --accent #2547ea / --brand-700 #1d3fd6): primary teal
    // #0da7c6 -> #2547ea, darker teal shading #0b6988 -> #1d3fd6. The navy
    // darks/outlines (#0c1c32, #01020b) stay so the mark still reads. The
    // master vector in branding/ is untouched; only this derived theme
    // asset is recolored, so a custom uploaded logo keeps its own colors.
    const logo = read("themes/default/assets/img/logo.svg");
    const lower = logo.toLowerCase();
    expect(lower).toContain("#2547ea");
    expect(lower).toContain("#1d3fd6");
    expect(lower).not.toContain("#0da7c6");
    expect(lower).not.toContain("#0b6988");
    // The square icon crop is unchanged by the recolor.
    expect(logo).toContain('viewBox="35 75 190 190"');
    // The eyes stay white: the master vector has no white fill at all —
    // the eye whites are unpainted negative space (the page background
    // showing through between the blue face and the navy pupils), so there
    // is no white fill to preserve and none to invent. What the recolor
    // must not do is paint over them, so pin the exact census: only the
    // five teal paths turned blue, every other fill is the master's navy.
    const fills: string[] = [];
    for (const m of lower.matchAll(/fill="(#[0-9a-f]{6})"/g)) {
      if (m[1] !== undefined) fills.push(m[1]);
    }
    const census = new Map<string, number>();
    for (const fill of fills) census.set(fill, (census.get(fill) ?? 0) + 1);
    expect([...census.entries()].sort()).toEqual([
      ["#01020b", 14],
      ["#0c1c32", 16],
      ["#1d3fd6", 2],
      ["#2547ea", 3],
    ]);
    // Both eye pupils keep the master's navy fill (their `d` is pinned
    // above by prefix; here the fill on the same element is checked).
    expect(logo).toMatch(/<path d="M99\.19,167\.19[^"]*" fill="#0c1c32">/);
    expect(logo).toMatch(/<path d="M162\.75,166\.01[^"]*" fill="#0c1c32">/);
  });

  test("siteLogoUrl accepts media/theme/absolute URLs and an empty (text-mark) value", () => {
    for (const good of [
      "",
      "/attachments/pub/2026/12/01/images/custom-logo.svg",
      "/assets/themes/default/img/logo.svg",
      "https://cdn.example.org/logo.png",
    ]) {
      const { patch, errors } = validateSettingsPatch({ siteLogoUrl: good });
      expect(errors, `siteLogoUrl ${JSON.stringify(good)} should validate`).toEqual({});
      expect(patch.siteLogoUrl).toBe(good);
    }
    for (const bad of [
      "not a url",
      "javascript:alert(1)",
      "//evil.example/x.svg",
      "ftp://example.org/x.svg",
    ]) {
      const { errors } = validateSettingsPatch({ siteLogoUrl: bad });
      expect(errors.siteLogoUrl, `siteLogoUrl ${JSON.stringify(bad)} should be rejected`).toBeDefined();
    }
    const { errors } = validateSettingsPatch({ siteLogoUrl: 42 });
    expect(errors.siteLogoUrl).toBeDefined();
  });

  test("logo renders from settings and follows setting updates without touching theme files", async () => {
    const app = await bootApp();
    await app.userId("root", ["superadmin"]);
    const admin = await app.login("users", "root");
    const home = async () => {
      const res = await app.get("/");
      expect(res.status).toBe(200);
      return res.text();
    };

    // Fresh seed: the default owl logo renders in header and footer.
    let html = await home();
    expect(html).toContain("Owl Graduation");
    expect(html).not.toContain("Nusantara");
    expect(html).toContain('class="brand-logo"');
    expect(html).toContain('src="/assets/themes/default/img/logo.svg"');
    expect(html).toContain('alt="Owl Graduation"');
    // The bundled default logo is really served as a theme asset, blue.
    const logo = await app.get("/assets/themes/default/img/logo.svg");
    expect(logo.status).toBe(200);
    const servedLogo = (await logo.text()).toLowerCase();
    expect(servedLogo).toContain("<svg");
    expect(servedLogo).toContain("#2547ea");
    expect(servedLogo).not.toContain("#0da7c6");
    expect(servedLogo).not.toContain("#0b6988");

    // Clearing the logo falls back to the text brand-mark.
    const cleared = await app.rpc("setting.update", { patch: { siteLogoUrl: "" } }, admin);
    expect(cleared.body.error).toBeUndefined();
    expect(cleared.body.result.siteLogoUrl).toBe("");
    html = await home();
    expect(html).not.toContain("brand-logo");
    expect(html).toContain('<span class="brand-mark">OG</span>');

    // A media-library URL renders as the logo.
    const media = await app.rpc(
      "setting.update",
      { patch: { siteLogoUrl: "/attachments/pub/2026/12/01/images/custom-logo.svg" } },
      admin,
    );
    expect(media.body.error).toBeUndefined();
    html = await home();
    expect(html).toContain('src="/attachments/pub/2026/12/01/images/custom-logo.svg"');

    // Renaming the institution in settings renames header/footer with no theme edit.
    const renamed = await app.rpc(
      "setting.update",
      { patch: { siteName: "Harbor College", siteShortName: "HC", siteLogoUrl: "" } },
      admin,
    );
    expect(renamed.body.error).toBeUndefined();
    html = await home();
    expect(html).toContain("Harbor College");
    expect(html).toContain('<span class="brand-mark">HC</span>');
    expect(html).not.toContain("Owl Graduation");
  });
});
