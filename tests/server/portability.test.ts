/**
 * Runs the migration, seed and core queries against PostgreSQL and MySQL when
 * `TEST_POSTGRES_URL` / `TEST_MYSQL_URL` point at disposable databases (CI provides both).
 */
import { describe, expect, test } from "bun:test";
import { createUser } from "../../src/server/accounts";
import { createSession, findSession } from "../../src/server/auth/sessions";
import { listPublic, saveArticle, searchPublic } from "../../src/server/content/articles";
import { openDatabase } from "../../src/server/db";
import { migrate, pendingMigrations } from "../../src/server/db/migrate";
import { seed } from "../../src/server/db/seed";
import { SettingsStore } from "../../src/server/settings-store";

const targets = [
  ["postgres", process.env.TEST_POSTGRES_URL],
  ["mysql", process.env.TEST_MYSQL_URL],
] as const;

for (const [name, url] of targets) {
  describe.skipIf(!url)(`${name} portability`, () => {
    test("migrates, seeds and serves core queries", async () => {
      const db = await openDatabase(url ?? "");
      try {
        const tables: { name: string }[] =
          name === "postgres"
            ? await db.sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema()`
            : await db.sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()`;
        for (const { name: table } of tables) {
          await db.sql.unsafe(`DROP TABLE IF EXISTS ${table} CASCADE`);
        }
        expect(await migrate(db)).toEqual(["0001", "0002", "0003", "0004"]);
        expect(await pendingMigrations(db)).toEqual([]);
        await seed(db);
        await seed(db);
        const store = new SettingsStore(db);
        const site = await store.update({ siteName: "Portable" }, null);
        expect(site.siteName).toBe("Portable");
        await store.setModule("forum", false);
        expect((await store.modules()).forum).toBe(false);
        const userId = await createUser(
          db,
          {
            email: "p@x.test",
            username: "p",
            displayName: "P",
            password: "portable password",
            status: "active",
            roles: ["superadmin"],
          },
          site,
        );
        const { token } = await createSession(db, "users", userId, { ip: "127.0.0.1", userAgent: "test" });
        expect((await findSession(db, "users", token))?.ownerId).toBe(userId);
        expect(await findSession(db, "members", token)).toBeNull();
        const input = {
          type: "post",
          title: "100% Portable",
          slug: "portable",
          excerpt: null,
          body: "<p>ok</p>",
          status: "published",
          seoTitle: null,
          seoDescription: null,
          canonicalUrl: null,
          noindex: false,
          publishedAt: null,
        } as const;
        await saveArticle(db, null, input, userId);
        expect((await listPublic(db, "post", 10)).total).toBe(1);
        expect((await searchPublic(db, "100%")).map((a) => a.slug)).toEqual(["portable"]);
        expect(await searchPublic(db, "_ortable")).toEqual([]);
      } finally {
        await db.close();
      }
    }, 30_000);
  });
}
