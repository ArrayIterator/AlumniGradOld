/**
 * Transaction-mode pooler regression test.
 *
 * The Vercel boot failed with
 * `PostgresError: prepared statement "PSELECT version FROM schema_migrations$0" already exists`
 * because `Bun.sql` prepares named statements by default and a transaction-mode pooler
 * (PgBouncer/Supavisor, e.g. the Supabase transaction pooler on port 6543) reuses server
 * connections across sessions without `DISCARD ALL`: the second boot's identical query
 * collides with the first boot's statement on the same backend. `openDatabase` now opens
 * PostgreSQL with `prepare: false`, so no named statement is ever created.
 *
 * Runs only when `TEST_PGBOUNCER_URL` points at a transaction-mode pooler over a
 * disposable database (local rig: PgBouncer 1.22 `pool_mode = transaction`,
 * `default_pool_size = 1`, in front of PostgreSQL 16 on `127.0.0.1:6432`).
 * Skipped everywhere else, like the other live-database portability tests.
 */
import { describe, expect, test } from "bun:test";
import { openDatabase } from "../../src/server/db";
import { migrate, pendingMigrations } from "../../src/server/db/migrate";

const url = process.env.TEST_PGBOUNCER_URL;

describe.skipIf(!url)("transaction-mode pooler", () => {
  test("two sequential boots through the pooler both migrate", async () => {
    const setup = await openDatabase(url ?? "");
    try {
      const tables: { name: string }[] =
        await setup.sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema()`;
      for (const { name } of tables) {
        await setup.sql.unsafe(`DROP TABLE IF EXISTS ${name} CASCADE`);
      }
    } finally {
      await setup.close();
    }
    // First boot (the `initVercelApp` path): migrate, then close. Its prepared
    // statements stay on the pooled backend.
    const first = await openDatabase(url ?? "");
    try {
      expect(await migrate(first)).toEqual(["0001", "0002", "0003", "0004"]);
    } finally {
      await first.close();
    }
    // Second boot: a fresh client through the same pooler reuses the backend.
    // With named prepared statements this fails with
    // `prepared statement "PSELECT version FROM schema_migrations$0" already exists`.
    const second = await openDatabase(url ?? "");
    try {
      expect(await pendingMigrations(second)).toEqual([]);
      expect(await migrate(second)).toEqual([]);
    } finally {
      await second.close();
    }
  }, 30_000);
});
