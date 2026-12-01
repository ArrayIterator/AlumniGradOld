/**
 * WordPress-style taxonomy URLs: `/category/<slug>` and `/tag/<slug>` with
 * configurable bases, 301 redirects from the retired `/archive/*` URLs, and
 * settings validation for the bases. Every test exercises real behaviour over
 * HTTP on a local boot (temp DB).
 *
 * Mapping (see `docs/taxonomy-urls.md`):
 * - `/category/stories` → published posts (was `/archive/stories`)
 * - `/category/careers` → open jobs, module-gated (was `/archive/careers`)
 * - `/category/<slug>` → articles in the `terms` row with `taxonomy='category'`
 * - `/tag/<slug>` → articles in the `terms` row with `taxonomy='tag'`
 * - `/archive`, `/archive/stories`, `/archive/careers` → 301 to the new URL
 *   (locale prefix and query string preserved); anything else under
 *   `/archive/` was never a route and still 404s.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { RPC_ERRORS } from "../../src/server/rpc/core";
import { bootApp, SITE } from "./helpers";

let app: Awaited<ReturnType<typeof bootApp>>;
let admin: { cookie: string; csrf: string };

/** Seeds one published post and links it to a category term and a tag term. */
async function seedTaggedPost(): Promise<{ postId: string }> {
  const saved = await app.rpc(
    "article.save",
    {
      type: "post",
      title: "Reunion 2026",
      slug: "reunion-2026",
      body: "<p>See you</p>",
      status: "published",
    },
    admin,
  );
  expect(saved.body.error).toBeUndefined();
  const postId = saved.body.result.id as string;
  const other = await app.rpc(
    "article.save",
    {
      type: "post",
      title: "Untagged Post",
      slug: "untagged-post",
      body: "<p>plain</p>",
      status: "published",
    },
    admin,
  );
  expect(other.body.error).toBeUndefined();
  const catId = "c0000000-0000-0000-0000-000000000001";
  const tagId = "c0000000-0000-0000-0000-000000000002";
  await app.db.sql`INSERT INTO terms (id, taxonomy, slug, name) VALUES
    (${catId}, ${"category"}, ${"reunion"}, ${"Reunion"}),
    (${tagId}, ${"tag"}, ${"alumni"}, ${"Alumni"})`;
  await app.db.sql`INSERT INTO article_terms (article_id, term_id) VALUES
    (${postId}, ${catId}), (${postId}, ${tagId})`;
  return { postId };
}

beforeAll(async () => {
  app = await bootApp();
  await app.userId("root", ["superadmin"]);
  admin = await app.login("users", "root");
  await seedTaggedPost();
});

describe("category listings", () => {
  test("stories and careers render under /category/, locale-prefixed too", async () => {
    const stories = await app.get("/category/stories");
    expect(stories.status).toBe(200);
    expect(await stories.text()).toContain("/post/reunion-2026");
    expect((await app.get("/en/category/stories")).status).toBe(200);
    const careers = await app.get("/category/careers");
    expect(careers.status).toBe(200);
    expect(await careers.text()).toContain("Careers");
    expect((await app.get("/en/category/careers")).status).toBe(200);
  });

  test("a category term lists only its articles; unknown slugs and bare /category 404", async () => {
    const html = await (await app.get("/category/reunion")).text();
    expect(html).toContain("/post/reunion-2026");
    expect(html).not.toContain("/post/untagged-post");
    expect((await app.get("/category/reunion")).status).toBe(200);
    expect((await app.get("/category/no-such-term")).status).toBe(404);
    expect((await app.get("/category")).status).toBe(404);
    expect((await app.get("/category/announcements")).status).toBe(404);
  });

  test("careers listing hides when the module is off, and lists open jobs when on", async () => {
    const created = await app.rpc(
      "job.create",
      { title: "Backend Engineer", company: "Acme", location: "Jakarta", employmentType: "full_time" },
      admin,
    );
    expect(created.body.error).toBeUndefined();
    expect(await (await app.get("/category/careers")).text()).toContain("Backend Engineer");
    await app.rpc("module.toggle", { key: "careers", enabled: false }, admin);
    expect((await app.get("/category/careers")).status).toBe(404);
    await app.rpc("module.toggle", { key: "careers", enabled: true }, admin);
    expect((await app.get("/category/careers")).status).toBe(200);
  });
});

describe("tag listings", () => {
  test("a tag lists only its articles and the post page links to it", async () => {
    const res = await app.get("/tag/alumni");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("/post/reunion-2026");
    expect(html).not.toContain("/post/untagged-post");
    expect((await app.get("/en/tag/alumni")).status).toBe(200);
    const post = await (await app.get("/post/reunion-2026")).text();
    expect(post).toContain('href="/tag/alumni"');
    expect(post).toContain('href="/category/stories"');
  });

  test("unknown tags and bare /tag 404", async () => {
    expect((await app.get("/tag/no-such-tag")).status).toBe(404);
    expect((await app.get("/tag")).status).toBe(404);
  });
});

describe("retired /archive/* URLs", () => {
  test("301 to the new taxonomy URLs, preserving locale prefix and query", async () => {
    const cases: [string, string][] = [
      ["/archive", `${SITE}/category/stories`],
      ["/archive/stories", `${SITE}/category/stories`],
      ["/archive/careers", `${SITE}/category/careers`],
      ["/en/archive/stories", `${SITE}/en/category/stories`],
      ["/en/archive/careers", `${SITE}/en/category/careers`],
      ["/archive/stories?page=2", `${SITE}/category/stories?page=2`],
    ];
    for (const [from, to] of cases) {
      const res = await app.get(from);
      expect(res.status).toBe(301);
      expect(res.headers.get("location")).toBe(to);
      expect(await res.text()).toBe("");
    }
  });

  test("careers redirect 404s while the module is off; other /archive/ slugs 404", async () => {
    await app.rpc("module.toggle", { key: "careers", enabled: false }, admin);
    expect((await app.get("/archive/careers")).status).toBe(404);
    await app.rpc("module.toggle", { key: "careers", enabled: true }, admin);
    expect((await app.get("/archive/careers")).status).toBe(301);
    expect((await app.get("/archive/alumni")).status).toBe(404);
    expect((await app.get("/archive/stories/extra")).status).toBe(404);
  });
});

describe("configurable bases", () => {
  test("custom bases rewrite routes, redirects, sitemap and template links", async () => {
    const updated = await app.rpc(
      "setting.update",
      { patch: { categoryBase: "kategori", tagBase: "label" } },
      admin,
    );
    expect(updated.body.error).toBeUndefined();
    expect(updated.body.result.categoryBase).toBe("kategori");
    expect(updated.body.result.tagBase).toBe("label");

    expect((await app.get("/kategori/stories")).status).toBe(200);
    expect((await app.get("/kategori/careers")).status).toBe(200);
    expect((await app.get("/kategori/reunion")).status).toBe(200);
    expect((await app.get("/label/alumni")).status).toBe(200);
    // The default bases stop routing once replaced (WordPress behaviour:
    // only the configured base exists).
    expect((await app.get("/category/stories")).status).toBe(404);
    expect((await app.get("/tag/alumni")).status).toBe(404);
    // Old archive URLs redirect to the *custom* bases.
    const res = await app.get("/archive/stories");
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${SITE}/kategori/stories`);
    const home = await (await app.get("/")).text();
    expect(home).toContain('href="/kategori/stories"');
    const xml = await (await app.get("/sitemap.xml")).text();
    expect(xml).toContain(`${SITE}/kategori/stories`);
    expect(xml).toContain(`${SITE}/kategori/careers`);
    expect(xml).not.toContain("/archive/");

    await app.rpc("setting.update", { patch: { categoryBase: "category", tagBase: "tag" } }, admin);
    expect((await app.get("/category/stories")).status).toBe(200);
  });

  test("invalid bases are rejected by setting.update", async () => {
    const invalid: Record<string, unknown>[] = [
      { categoryBase: "" },
      { categoryBase: "has space" },
      { categoryBase: "has/slash" },
      { categoryBase: "UPPER" },
      { categoryBase: "a" },
      { categoryBase: "api" },
      { categoryBase: "archive" },
      { categoryBase: "post" },
      { categoryBase: "dashboard" },
      { categoryBase: "id" },
      { tagBase: "" },
      { tagBase: "events" },
      { categoryBase: "kategori", tagBase: "kategori" },
      { categoryBase: "tag" },
      { tagBase: "category" },
      { categoryBase: "dashboard", tagBase: "label" },
    ];
    for (const patch of invalid) {
      const { body } = await app.rpc("setting.update", { patch }, admin);
      expect(body.error?.code).toBe(RPC_ERRORS.invalidParams);
      expect(body.error?.message).toBe("Invalid settings");
    }
    // Bases are unchanged after the rejected patches.
    const settings = await app.settings.get();
    expect(settings.categoryBase).toBe("category");
    expect(settings.tagBase).toBe("tag");
  });
});

describe("sitemap and internal links", () => {
  test("sitemap lists taxonomy URLs and no /archive/ URL", async () => {
    const xml = await (await app.get("/sitemap.xml")).text();
    expect(xml).toContain(`${SITE}/category/stories`);
    expect(xml).toContain(`${SITE}/category/careers`);
    expect(xml).not.toContain("/archive/");
  });

  test("homepage and footer link the new taxonomy URLs", async () => {
    const home = await (await app.get("/")).text();
    expect(home).toContain('href="/category/stories"');
    expect(home).not.toContain("/archive/");
    const footer = await (await app.get("/category/careers")).text();
    expect(footer).toContain('href="/category/careers"');
  });
});
