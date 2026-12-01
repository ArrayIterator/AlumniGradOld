import { describe, expect, test } from "bun:test";
import {
  formatDateTokens,
  OPTIONAL_TEMPLATES,
  REQUIRED_TEMPLATES,
  renderView,
  resolveTemplate,
  TEMPLATE_HIERARCHY,
  TEMPLATE_SOURCES,
  type TemplateName,
} from "../mockup/src/lib/theme-engine";

const ALL = new Set(Object.keys(TEMPLATE_SOURCES) as TemplateName[]);
const only = (...names: TemplateName[]) => new Set<TemplateName>(names);

const ctx = {
  site: {
    name: "Owl Graduation",
    short: "OG",
    tagline: "t",
    url: "https://alumni.owlgraduation.example",
    lang: "en",
    year: 2026,
    navigation: [],
    modules: { events: true, agenda: true, careers: true },
  },
  theme: { policy: "all_enabled", default: "system" },
  seo: { title: "Hello <World>", description: "d", path: "/post/x", type: "Article" },
};

describe("Handlebars fallback hierarchy", () => {
  test("every chain terminates in a required template", () => {
    for (const chain of Object.values(TEMPLATE_HIERARCHY)) {
      expect(REQUIRED_TEMPLATES).toContain(chain.at(-1) as TemplateName);
    }
  });
  test("manifest lists every shipped template exactly once", () => {
    expect(new Set([...REQUIRED_TEMPLATES, ...OPTIONAL_TEMPLATES])).toEqual(ALL);
  });
  test("prefers the most specific template", () => {
    expect(resolveTemplate("announcement", ALL).resolved).toBe("announcement");
  });
  test("announcement → page → singular", () => {
    expect(resolveTemplate("announcement", only("page", "singular")).resolved).toBe("page");
    expect(resolveTemplate("announcement", only("singular")).resolved).toBe("singular");
  });
  test("404-search falls back to 404; events falls back to archive", () => {
    expect(resolveTemplate("404-search", only("404")).resolved).toBe("404");
    expect(resolveTemplate("events", only("archive")).resolved).toBe("archive");
  });
  test("throws when a required template is missing", () => {
    expect(() => resolveTemplate("post", only("page"))).toThrow(/missing required template/);
  });
});

describe("rendering", () => {
  test("escapes user content and emits SEO head", () => {
    const { html, resolved } = renderView(
      "post",
      {
        ...ctx,
        entry: {
          title: "<script>x</script>",
          body: "<p>Hi</p>",
          published_at: "2026-11-20T10:00:00Z",
          tags: [],
        },
        related: [],
      },
      ALL,
    );
    expect(resolved).toBe("post");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain('<link rel="canonical" href="https://alumni.owlgraduation.example/post/x">');
    expect(html).toContain("<title>Hello &lt;World&gt; </title>".replace(" </title>", "</title>"));
  });
  test("renders 404 when nothing else matches", () => {
    expect(renderView("404", ctx, ALL).html).toContain("<!doctype html>");
  });
});

describe("date_format tokens", () => {
  test("formats long and short tokens", () => {
    // Timezone-independent: build the instant in UTC, not local server time —
    // `new Date(2026, 11, 15, 18, 5)` is 18:05 local, which is 11:05 UTC in WIB.
    const iso = new Date(Date.UTC(2026, 11, 15, 18, 5)).toISOString();
    expect(formatDateTokens(iso, "dddd, D MMMM YYYY · HH:mm", { timeZone: "UTC", locale: "en" })).toBe(
      "Tuesday, 15 December 2026 · 18:05",
    );
    expect(formatDateTokens(iso, "D MMM", { timeZone: "UTC", locale: "en" })).toBe("15 Dec");
    // Institutional default (SKILL §3): Asia/Jakarta + id — 18:05 UTC is 01:05 the next day.
    expect(formatDateTokens(iso, "dddd, D MMMM YYYY · HH:mm")).toBe("Rabu, 16 Desember 2026 · 01:05");
    expect(formatDateTokens(null, "D MMM")).toBe("");
  });
});
