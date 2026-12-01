/**
 * Public dead-ends: seeded pages, the careers listing, sitemap/robots, the
 * agenda `.ics` feed, and the `support.list` unauthenticated error message.
 * Every test exercises real behaviour over HTTP on a local boot (temp DB).
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { RPC_ERRORS } from "../../src/server/rpc/core";
import { bootApp, SITE } from "./helpers";

let app: Awaited<ReturnType<typeof bootApp>>;
let admin: { cookie: string; csrf: string };

beforeAll(async () => {
  app = await bootApp();
  await app.userId("root", ["superadmin"]);
  admin = await app.login("users", "root");
});

describe("seeded public pages", () => {
  test("nav and footer pages render with their seeded copy", async () => {
    for (const [slug, snippet] of [
      ["about-the-alumni-association", "menghubungkan para alumni"],
      ["code-of-conduct", "tidak menoleransi pelecehan"],
      ["privacy-policy", "tidak menjual data pribadi"],
    ] as const) {
      const res = await app.get(`/page/${slug}`);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain(snippet);
    }
  });

  test("locale-prefixed page URLs render too", async () => {
    const res = await app.get("/en/page/about-the-alumni-association");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Tentang Ikatan Alumni");
  });
});

describe("careers listing", () => {
  test("renders an empty state, lists open jobs, and hides when the module is off", async () => {
    const empty = await app.get("/category/careers");
    expect(empty.status).toBe(200);
    const emptyHtml = await empty.text();
    expect(emptyHtml).toContain("Careers");
    // Default locale is `id`: the empty state renders through the theme translator.
    expect(emptyHtml).toContain("Belum ada konten di sini. Silakan kembali lagi.");
    // The `/en/` page is 200 with the same listing; its `{{__}}` strings still
    // render in Indonesian — pre-existing: `loadTheme` only loads the default
    // locale's dictionaries because `theme.json` ships snake_case
    // (`supported_locales`) while `ThemeManifest` reads camelCase. Out of scope
    // here; the English bundle entry exists for when that is fixed.
    expect((await app.get("/en/category/careers")).status).toBe(200);

    const created = await app.rpc(
      "job.create",
      { title: "Backend Engineer", company: "Acme", location: "Jakarta", employmentType: "full_time" },
      admin,
    );
    expect(created.body.error).toBeUndefined();
    const html = await (await app.get("/category/careers")).text();
    expect(html).toContain("Backend Engineer");
    expect(html).toContain("Acme");
    expect(html).toContain("Full-time");
    expect(html).not.toContain("Belum ada konten di sini. Silakan kembali lagi.");

    await app.rpc("module.toggle", { key: "careers", enabled: false }, admin);
    expect((await app.get("/category/careers")).status).toBe(404);
    await app.rpc("module.toggle", { key: "careers", enabled: true }, admin);
    expect((await app.get("/category/careers")).status).toBe(200);
  });
});

describe("sitemap and robots", () => {
  test("sitemap.xml lists the home URL, locale homes, taxonomy listings and seeded pages", async () => {
    const res = await app.get("/sitemap.xml");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    const xml = await res.text();
    expect(xml.startsWith("<?xml")).toBe(true);
    expect(xml).toContain("<urlset");
    expect(xml).toContain(`${SITE}/`);
    expect(xml).toContain(`${SITE}/en/`);
    expect(xml).toContain(`${SITE}/category/stories`);
    expect(xml).toContain(`${SITE}/category/careers`);
    expect(xml).not.toContain("/archive/");
    expect(xml).toContain(`${SITE}/page/about-the-alumni-association`);
    expect(xml).toContain(`${SITE}/page/code-of-conduct`);
    expect(xml).toContain(`${SITE}/page/privacy-policy`);
  });

  test("robots.txt allows all and points at the sitemap", async () => {
    const res = await app.get("/robots.txt");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    const text = await res.text();
    expect(text).toContain("User-agent: *");
    expect(text).toContain("Allow: /");
    expect(text).toContain(`Sitemap: ${SITE}/sitemap.xml`);
  });
});

describe("agenda.ics feed", () => {
  test("returns a valid VCALENDAR over HTTP and includes public entries", async () => {
    const now = new Date();
    const start = new Date(now.getTime() + 86_400_000).toISOString().replace("T", " ").slice(0, 19);
    const end = new Date(now.getTime() + 2 * 86_400_000).toISOString().replace("T", " ").slice(0, 19);
    await app.db.sql`INSERT INTO agendas (id, title, kind, starts_at, ends_at, location, visibility, rrule)
      VALUES (${"a0000000-0000-0000-0000-000000000001"}, ${"Reunion Weekend"}, ${"institutional"},
        ${start}, ${end}, ${"Jakarta"}, ${"public"}, ${null})`;
    const res = await app.get("/agenda.ics");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/calendar");
    const ics = await res.text();
    expect(ics.startsWith("BEGIN:VCALENDAR")).toBe(true);
    expect(ics).toContain("END:VCALENDAR");
    expect(ics).toContain("SUMMARY:Reunion Weekend");
  });
});

describe("support.list unauthenticated error", () => {
  test("says 'Authentication required', like every other method", async () => {
    const { body } = await app.rpc("support.list", {});
    expect(body.error?.code).toBe(RPC_ERRORS.unauthenticated);
    expect(body.error?.message).toBe("Authentication required");
  });
});
