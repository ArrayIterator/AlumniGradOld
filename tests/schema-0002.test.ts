import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, test } from "bun:test";
import { loadConfig, stableBuildId } from "../src/server/config";
import { splitStatements } from "../src/server/db/migrate";

const ddl0001 = await Bun.file(new URL("../migrations/0001_baseline.sql", import.meta.url)).text();
const ddl0002 = await Bun.file(new URL("../migrations/0002_i18n_timezone.sql", import.meta.url)).text();
let db: Database;
const uuid = () => crypto.randomUUID();

beforeAll(() => {
  db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(ddl0001);
  db.exec(ddl0002);
});

describe("migration 0002 tables", () => {
  test("creates the i18n, observability and analytics tables", () => {
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name);
    for (const name of [
      "translations",
      "content_translations",
      "system_error_logs",
      "http_access_logs",
      "mcp_execution_logs",
      "analytics_daily",
    ]) {
      expect(tables).toContain(name);
    }
  });

  test("adds timezone and preferred_locale to users and members", () => {
    for (const table of ["users", "members"]) {
      const cols = db
        .query<{ name: string; dflt_value: string | null }, []>(`PRAGMA table_info(${table})`)
        .all();
      expect(cols.map((c) => c.name)).toContain("timezone");
      expect(cols.map((c) => c.name)).toContain("preferred_locale");
      expect(cols.find((c) => c.name === "timezone")?.dflt_value).toContain("Asia/Jakarta");
      expect(cols.find((c) => c.name === "preferred_locale")?.dflt_value).toContain("id");
    }
    const id = uuid();
    db.run("INSERT INTO users (id, email, username, display_name) VALUES (?, ?, ?, 'U')", [
      id,
      `${id}@x.id`,
      id.slice(0, 8),
    ]);
    const row = db
      .query<{ timezone: string; preferred_locale: string }, [string]>(
        "SELECT timezone, preferred_locale FROM users WHERE id = ?",
      )
      .get(id);
    expect(row?.timezone).toBe("Asia/Jakarta");
    expect(row?.preferred_locale).toBe("id");
  });

  test("translations carries default_value, value and is_override", () => {
    const cols = db.query<{ name: string }, []>("PRAGMA table_info(translations)").all();
    for (const name of ["default_value", "value", "is_override"]) {
      expect(cols.map((c) => c.name)).toContain(name);
    }
    expect(() =>
      db.run(
        "INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override) VALUES (?, 'en', 'core', '', 'Home', 'Home', 'Home', 2)",
        [uuid()],
      ),
    ).toThrow();
  });
});

describe("translations default vs override, including en", () => {
  test("an English string can be overridden and reset per row", () => {
    const id = uuid();
    db.run(
      "INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override) VALUES (?, 'en', 'core', '', 'Home', 'Home', 'Home', 0)",
      [id],
    );
    // Override the English text.
    db.run("UPDATE translations SET value = 'Start page', is_override = 1 WHERE id = ?", [id]);
    const over = db
      .query<{ value: string; is_override: number; default_value: string }, [string]>(
        "SELECT value, is_override, default_value FROM translations WHERE id = ?",
      )
      .get(id);
    expect(over).toMatchObject({ value: "Start page", is_override: 1, default_value: "Home" });
    // Reset this one row: the shipped default comes back, the override flag clears.
    db.run("UPDATE translations SET value = default_value, is_override = 0 WHERE id = ?", [id]);
    const reset = db
      .query<{ value: string; is_override: number }, [string]>(
        "SELECT value, is_override FROM translations WHERE id = ?",
      )
      .get(id);
    expect(reset).toEqual({ value: "Home", is_override: 0 });
  });

  test("reset all per locale and domain leaves other locales alone", () => {
    const rows = ["a", "b"].map((key) => {
      const rowId = uuid();
      db.run(
        "INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override) VALUES (?, 'en', 'core', '', ?, ?, ?, 1)",
        [rowId, key, `Default ${key}`, `Custom ${key}`],
      );
      return rowId;
    });
    const otherId = uuid();
    db.run(
      "INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override) VALUES (?, 'id', 'core', '', 'a', 'Default a', 'Kustom a', 1)",
      [otherId],
    );
    db.run(
      "UPDATE translations SET value = default_value, is_override = 0 WHERE locale = 'en' AND domain = 'core' AND is_override = 1",
    );
    for (const rowId of rows) {
      const row = db
        .query<{ value: string; is_override: number }, [string]>(
          "SELECT value, is_override FROM translations WHERE id = ?",
        )
        .get(rowId);
      expect(row?.is_override).toBe(0);
      expect(row?.value).toMatch(/^Default /);
    }
    const other = db
      .query<{ is_override: number }, [string]>("SELECT is_override FROM translations WHERE id = ?")
      .get(otherId);
    expect(other?.is_override).toBe(1);
  });

  test("the override key is (locale, domain, context, source_key)", () => {
    const key = uuid();
    db.run(
      "INSERT INTO translations (id, locale, domain, context, source_key, default_value, value) VALUES (?, 'en', 'core', 'verb', ?, 'Post', 'Post')",
      [uuid(), key],
    );
    // Same source key, different context: a different row.
    expect(() =>
      db.run(
        "INSERT INTO translations (id, locale, domain, context, source_key, default_value, value) VALUES (?, 'en', 'core', 'noun', ?, 'Post', 'Post')",
        [uuid(), key],
      ),
    ).not.toThrow();
    // Exact duplicate: rejected.
    expect(() =>
      db.run(
        "INSERT INTO translations (id, locale, domain, context, source_key, default_value, value) VALUES (?, 'en', 'core', 'verb', ?, 'Post', 'Post')",
        [uuid(), key],
      ),
    ).toThrow();
  });
});

describe("content_translations", () => {
  test("one slug per entity type and locale, one translation per entity and locale", () => {
    const entity = uuid();
    db.run(
      "INSERT INTO content_translations (id, entity_type, entity_id, locale, title, slug) VALUES (?, 'article', ?, 'id', 'T', 'slug-sama')",
      [uuid(), entity],
    );
    // Same slug in English: allowed (per-locale slugs).
    expect(() =>
      db.run(
        "INSERT INTO content_translations (id, entity_type, entity_id, locale, title, slug) VALUES (?, 'article', ?, 'en', 'T', 'slug-sama')",
        [uuid(), entity],
      ),
    ).not.toThrow();
    // Same entity, same locale, different slug: rejected (one translation per locale).
    expect(() =>
      db.run(
        "INSERT INTO content_translations (id, entity_type, entity_id, locale, title, slug) VALUES (?, 'article', ?, 'id', 'T', 'slug-lain')",
        [uuid(), entity],
      ),
    ).toThrow();
    // Same slug, same locale, different entity type: allowed.
    expect(() =>
      db.run(
        "INSERT INTO content_translations (id, entity_type, entity_id, locale, title, slug) VALUES (?, 'event', ?, 'id', 'T', 'slug-sama')",
        [uuid(), uuid()],
      ),
    ).not.toThrow();
  });
});

describe("articles and analytics invariants after 0002", () => {
  test("articles keeps its per-type slug uniqueness; per-locale slugs live in content_translations", () => {
    const slug = `s-${uuid().slice(0, 8)}`;
    db.run("INSERT INTO articles (id, article_type, title, slug, body) VALUES (?, 'post', 'T', ?, 'x')", [
      uuid(),
      slug,
    ]);
    expect(() =>
      db.run("INSERT INTO articles (id, article_type, title, slug, body) VALUES (?, 'post', 'T', ?, 'x')", [
        uuid(),
        slug,
      ]),
    ).toThrow();
  });

  test("analytics_daily allows one value per day and metric", () => {
    db.run("INSERT INTO analytics_daily (id, date, metric, value) VALUES (?, '2026-12-01', 'visits', 3)", [
      uuid(),
    ]);
    expect(() =>
      db.run("INSERT INTO analytics_daily (id, date, metric, value) VALUES (?, '2026-12-01', 'visits', 4)", [
        uuid(),
      ]),
    ).toThrow();
  });
});

describe("config: stable build id and no development secret fallback", () => {
  test("stableBuildId is deterministic per version and overridable", () => {
    expect(stableBuildId("0.1.0")).toBe(stableBuildId("0.1.0"));
    expect(stableBuildId("0.1.0")).toMatch(/^0\.1\.0-[0-9a-f]{12}$/);
    expect(stableBuildId("0.1.0")).not.toBe(stableBuildId("0.2.0"));
    expect(stableBuildId("0.1.0", "0.1.0-ci-123")).toBe("0.1.0-ci-123");
  });

  test("development without APP_SECRET refuses to start", () => {
    expect(() => loadConfig({ NODE_ENV: "development" })).toThrow(/APP_SECRET/);
    expect(() => loadConfig({})).toThrow(/APP_SECRET/);
    expect(loadConfig({ NODE_ENV: "development", APP_SECRET: "x".repeat(32) }).buildId).toBe(
      stableBuildId("0.1.0"),
    );
  });

  test("test mode uses a test-only secret, production still requires one", () => {
    expect(loadConfig({ NODE_ENV: "test" }).env).toBe("test");
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/APP_SECRET/);
  });
});

describe("splitStatements is quote-aware", () => {
  test("keeps semicolons inside strings and drops comments inside and outside them", () => {
    expect(
      splitStatements(
        "-- header\nCREATE TABLE a (x TEXT DEFAULT 'a;b -- not a comment');\n/* block ; comment */\nCREATE TABLE b (y TEXT DEFAULT 'it''s; fine');\n",
      ),
    ).toEqual([
      "CREATE TABLE a (x TEXT DEFAULT 'a;b -- not a comment')",
      "CREATE TABLE b (y TEXT DEFAULT 'it''s; fine')",
    ]);
  });

  test("keeps dollar-quoted bodies whole", () => {
    expect(
      splitStatements("CREATE FUNCTION f() RETURNS void AS $$ BEGIN; END; $$ LANGUAGE plpgsql;"),
    ).toEqual(["CREATE FUNCTION f() RETURNS void AS $$ BEGIN; END; $$ LANGUAGE plpgsql"]);
  });
});
