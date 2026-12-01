/** Portable FTS tests: token index, ranking, AND semantics, escaping, sync, locale. */
import { describe, expect, test } from "bun:test";
import { searchPublic, searchPublicPage } from "../../src/server/content/articles";
import { searchGlobal } from "../../src/server/content/search";
import {
  rebuildSearchIndex,
  searchIndexed,
  syncSearchIndex,
  tokenize,
} from "../../src/server/content/search-index";
import { freshDb } from "./helpers";

const ARTICLE = (id: string, title: string, slug: string, excerpt: string, body: string) =>
  `('${id}', 'post', '${title}', '${slug}', '${excerpt}', '${body}', 'published', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000')`;

describe("tokenize", () => {
  test("lower-cases, splits on punctuation, drops single characters and duplicates", () => {
    expect(tokenize("Alumni Gathering 2026! Gathering")).toEqual(["alumni", "gathering", "2026"]);
    expect(tokenize("a I b")).toEqual([]);
    expect(tokenize(null)).toEqual([]);
  });

  test("strips HTML tags and handles Indonesian words", () => {
    expect(tokenize("<p>Reuni Akbar</p> alumni")).toEqual(["reuni", "akbar", "alumni"]);
  });

  test("keeps numeric tokens such as 100 from '100%'", () => {
    expect(tokenize("100%")).toEqual(["100"]);
    expect(tokenize("%")).toEqual([]);
    expect(tokenize("_")).toEqual([]);
  });
});

describe("portable FTS via searchPublic", () => {
  test("ranks a title match above a body-only match", async () => {
    const db = await freshDb();
    await db.sql.unsafe(
      `INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at) VALUES ${ARTICLE("f0000000-0000-0000-0000-000000000001", "Beasiswa Penuh", "beasiswa-1", "x", "Tentang kampus")}, ${ARTICLE("f0000000-0000-0000-0000-000000000002", "Kabar Kampus", "beasiswa-2", "x", "Info beasiswa untuk alumni")}`,
    );
    const hits = await searchPublic(db, "Beasiswa");
    // Only the two fixtures matter here; the seed ships public pages whose
    // bodies may also match the token.
    expect(hits.map((a) => a.slug).filter((slug) => slug.startsWith("beasiswa-"))).toEqual([
      "beasiswa-1",
      "beasiswa-2",
    ]);
    await db.close();
  });

  test("multi-word queries require ALL tokens in one article", async () => {
    const db = await freshDb();
    await db.sql.unsafe(
      `INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at) VALUES ${ARTICLE("f0000000-0000-0000-0000-000000000003", "Alumni Gathering", "gathering-1", "x", "Reuni alumni")}, ${ARTICLE("f0000000-0000-0000-0000-000000000004", "Alumni Biasa", "biasa-1", "x", "Kabar alumni")}`,
    );
    const hits = await searchPublic(db, "alumni gathering");
    expect(hits.map((a) => a.slug)).toEqual(["gathering-1"]);
    await db.close();
  });

  test("matches Indonesian and English terms independently", async () => {
    const db = await freshDb();
    await db.sql.unsafe(
      `INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at) VALUES ${ARTICLE("f0000000-0000-0000-0000-000000000005", "Reuni Akbar Alumni", "reuni-1", "x", "Reuni tahunan")}, ${ARTICLE("f0000000-0000-0000-0000-000000000006", "Alumni Reunion Night", "reunion-1", "x", "Annual reunion")}`,
    );
    expect((await searchPublic(db, "Reuni")).map((a) => a.slug)).toEqual(["reuni-1"]);
    expect((await searchPublic(db, "Reunion")).map((a) => a.slug)).toEqual(["reunion-1"]);
    await db.close();
  });

  test("a partial token does not match (exact-token semantics)", async () => {
    const db = await freshDb();
    await db.sql.unsafe(
      `INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at) VALUES ${ARTICLE("f0000000-0000-0000-0000-000000000007", "Alumni Gathering", "gathering-2", "x", "Reuni")}`,
    );
    expect(await searchPublic(db, "gather")).toEqual([]);
    await db.close();
  });

  test("falls back to literal LIKE for token-less queries", async () => {
    const db = await freshDb();
    await db.sql.unsafe(
      `INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at) VALUES ${ARTICLE("f0000000-0000-0000-0000-000000000008", "100% Alumni", "seratus", "x", "Beasiswa 100%")}`,
    );
    expect((await searchPublic(db, "%")).map((a) => a.slug)).toEqual(["seratus"]);
    expect(await searchPublic(db, "_")).toEqual([]);
    await db.close();
  });

  test("paginates with a correct total", async () => {
    const db = await freshDb();
    for (let i = 1; i <= 3; i++) {
      await db.sql`INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at)
        VALUES (${`f0000000-0000-0000-0000-00000000001${i}`}, 'post', ${`Kabar ${i} Gathering`}, ${`kabar-${i}`}, 'x', 'gathering', 'published', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000')`;
    }
    const page = await searchPublicPage(db, "Gathering", 2, 0);
    expect(page.total).toBe(3);
    expect(page.items).toHaveLength(2);
    const page2 = await searchPublicPage(db, "Gathering", 2, 2);
    expect(page2.items).toHaveLength(1);
    await db.close();
  });
});

describe("search index sync", () => {
  test("rebuilds a type after rows are inserted outside the API", async () => {
    const db = await freshDb();
    expect(await syncSearchIndex(db, ["event"])).toEqual([]);
    await db.sql`INSERT INTO events (id, slug, title, summary, starts_at, audience, capacity, status, created_at)
      VALUES ('f0000000-0000-0000-0000-000000000010', 'gathering-night', 'Alumni Gathering Night', 'Malam gathering', '2026-12-05 18:00:00.000', 'public', 100, 'published', '2026-11-20 10:00:00.000')`;
    // The first search after a direct insert must find the row: sync notices
    // the row-count mismatch and rebuilds the event index.
    const res = await searchGlobal(db, "Gathering", ["event"], 20, undefined, "en");
    expect(res.total).toBe(1);
    expect(res.items[0]?.url).toBe("/events/gathering-night");
    await db.close();
  });

  test("rebuildSearchIndex covers all three types", async () => {
    const db = await freshDb();
    await db.sql.unsafe(
      `INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at) VALUES ${ARTICLE("f0000000-0000-0000-0000-000000000011", "Alumni Gathering", "gathering-3", "x", "Reuni")}`,
    );
    expect(await rebuildSearchIndex(db)).toBeGreaterThanOrEqual(1);
    expect((await searchIndexed(db, "article", ["gathering"])).length).toBe(1);
    await db.close();
  });

  test("draft articles are indexed but never returned", async () => {
    const db = await freshDb();
    await db.sql.unsafe(
      `INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at) VALUES ${ARTICLE("f0000000-0000-0000-0000-000000000012", "Rahasia Gathering", "rahasia", "x", "Draft gathering")}`,
    );
    await db.sql`UPDATE articles SET status = 'draft' WHERE id = 'f0000000-0000-0000-0000-000000000012'`;
    expect(await searchPublic(db, "Rahasia")).toEqual([]);
    await db.close();
  });
});

describe("search.global injection safety", () => {
  test("SQL metacharacters in the query are bound, never executed", async () => {
    const db = await freshDb();
    await db.sql.unsafe(
      `INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at) VALUES ${ARTICLE("f0000000-0000-0000-0000-000000000013", "Alumni Gathering", "gathering-4", "x", "Reuni")}`,
    );
    const res = await searchGlobal(db, "'; DROP TABLE articles; --", undefined, 20, undefined, "en");
    expect(res.total).toBe(0);
    // The table survived and still holds the inserted row (the seed also ships
    // public pages, so the total table count is not asserted here).
    const [count] = await db.sql`SELECT COUNT(*) AS n FROM articles WHERE slug = 'gathering-4'`;
    expect(Number(count?.n)).toBe(1);
    await db.close();
  });

  test("empty query is rejected", async () => {
    const db = await freshDb();
    await expect(searchGlobal(db, "   ", undefined, 20, undefined, "en")).rejects.toThrow();
    await db.close();
  });
});

describe("migration 0003", () => {
  test("applies 0001-0004 and creates search_index", async () => {
    const db = await freshDb();
    const versions = await db.sql`SELECT version FROM schema_migrations ORDER BY version`;
    expect((versions as Record<string, unknown>[]).map((r) => String(r.version))).toEqual([
      "0001",
      "0002",
      "0003",
      "0004",
    ]);
    const cols = await db.sql`SELECT name FROM pragma_table_info('search_index')`;
    expect((cols as Record<string, unknown>[]).map((c) => String(c.name))).toEqual([
      "entity_type",
      "entity_id",
      "token",
      "weight",
    ]);
    await db.close();
  });
});
