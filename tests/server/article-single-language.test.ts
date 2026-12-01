/**
 * Articles are single-language by default.
 *
 * The article flow takes no locale and no translations anywhere: `article.save`
 * accepts one title / excerpt / body, `saveArticle` writes only the canonical
 * `articles` row (plus the FTS index), and public rendering (`findPublic` /
 * `listPublic`) reads that row directly with no locale argument — a `/en/`
 * prefix switches the UI chrome only, never the article content. The shared
 * `content_translations` table has no resolver for articles, so a translation
 * row can only ever exist because someone inserted it explicitly; it is never
 * created, required, or read by the article path.
 *
 * These tests pin that contract. Each one would fail if multilingual handling
 * were forced onto articles: a required locale/translations parameter would
 * break the bare save, auto-created translation rows would break the
 * zero-rows assertion, and a locale fallback chain would break the
 * identical-rendering and inert-row assertions.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { newId } from "../../src/server/db";
import { bootApp } from "./helpers";

let app: Awaited<ReturnType<typeof bootApp>>;
let admin: { cookie: string; csrf: string };

beforeAll(async () => {
  app = await bootApp();
  await app.userId("root", ["superadmin"]);
  admin = await app.login("users", "root");
});

/**
 * Saves one article carrying content in a single language only — no `locale`,
 * no `translations`, no second-language field of any kind.
 * @param slug - unique slug for the article.
 * @returns the saved article id.
 */
async function saveSingleLanguagePost(slug: string): Promise<string> {
  const saved = await app.rpc(
    "article.save",
    {
      type: "post",
      title: "Reuni Akbar 2026",
      slug,
      excerpt: "Kabar terbaru dari ikatan alumni.",
      body: "<p>Selamat datang di reuni akbar.</p>",
      status: "published",
    },
    admin,
  );
  expect(saved.body.error).toBeUndefined();
  expect(saved.body.result.title).toBe("Reuni Akbar 2026");
  expect(saved.body.result.body).toBe("<p>Selamat datang di reuni akbar.</p>");
  return saved.body.result.id as string;
}

describe("articles are single-language by default", () => {
  test("saving an article in one language only succeeds and creates no translation rows", async () => {
    const id = await saveSingleLanguagePost("reuni-akbar-2026");
    // The save path never touches the shared translation table: no per-locale
    // rows are auto-created for the article.
    const rows = await app.db.sql`SELECT id FROM content_translations
      WHERE entity_id = ${id}`;
    expect(rows.length).toBe(0);
    // `article.get` returns exactly the single-language copy that was saved.
    const got = await app.rpc("article.get", { id }, admin);
    expect(got.body.error).toBeUndefined();
    expect(got.body.result.title).toBe("Reuni Akbar 2026");
    expect(got.body.result.body).toBe("<p>Selamat datang di reuni akbar.</p>");
  });

  test("the single-language copy renders identically with and without a locale prefix", async () => {
    const id = await saveSingleLanguagePost("reuni-akbar-2026-en-prefix");
    expect(id).toBeTruthy();
    const plain = await app.get("/post/reuni-akbar-2026-en-prefix");
    expect(plain.status).toBe(200);
    const plainHtml = await plain.text();
    expect(plainHtml).toContain("Reuni Akbar 2026");
    expect(plainHtml).toContain("<p>Selamat datang di reuni akbar.</p>");
    // The `/en/` prefix switches UI strings only: the article itself renders
    // the same canonical copy — there is no locale fallback chain that could
    // swap in, blank out, or 404 the content for a missing translation.
    const prefixed = await app.get("/en/post/reuni-akbar-2026-en-prefix");
    expect(prefixed.status).toBe(200);
    const prefixedHtml = await prefixed.text();
    expect(prefixedHtml).toContain("Reuni Akbar 2026");
    expect(prefixedHtml).toContain("<p>Selamat datang di reuni akbar.</p>");
  });

  test("an explicitly inserted translation row never overrides the canonical article", async () => {
    const id = await saveSingleLanguagePost("reuni-akbar-2026-explicit-row");
    // Simulate someone adding a translation explicitly, by hand, in the
    // shared table — the only way a translation row for an article can exist
    // today, since no article API writes one.
    await app.db.sql`INSERT INTO content_translations
        (id, entity_type, entity_id, locale, title, slug, excerpt, body_html, seo_meta)
      VALUES (${newId()}, 'article', ${id}, 'en', 'Grand Reunion 2026',
        'reuni-akbar-2026-explicit-row', 'Latest news from the alumni association.',
        '<p>Welcome to the grand reunion.</p>', ${null})`;
    // The row is inert: public rendering still serves the canonical
    // single-language copy on both the plain and the locale-prefixed URL.
    // Revisit this test if an explicit opt-in article-translation resolver is
    // ever added; until then it guards the no-fallback-chain contract.
    for (const path of ["/post/reuni-akbar-2026-explicit-row", "/en/post/reuni-akbar-2026-explicit-row"]) {
      const res = await app.get(path);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("Reuni Akbar 2026");
      expect(html).toContain("<p>Selamat datang di reuni akbar.</p>");
      expect(html).not.toContain("Grand Reunion 2026");
      expect(html).not.toContain("Welcome to the grand reunion.");
    }
  });
});
