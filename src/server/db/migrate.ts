/**
 * Forward-only SQL migrations. Files in `migrations/` named `NNNN_description.sql` are applied
 * in order and recorded in `schema_migrations`. Each file must be portable DDL; statements are
 * split on `;` at end of line, so migrations must not contain procedural blocks.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Db } from "./index";

/** Default location of migration files. */
export const MIGRATIONS_DIR = join(import.meta.dir, "../../../migrations");

/** A migration file on disk. */
export interface Migration {
  version: string;
  name: string;
  sql: string;
}

/**
 * Splits a migration into executable statements, dropping `--` comment lines.
 * @returns non-empty statements without their trailing semicolon.
 */
export function splitStatements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Loads migration files sorted by version. */
export async function loadMigrations(dir = MIGRATIONS_DIR): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  return Promise.all(
    files.map(async (file) => ({
      version: file.slice(0, 4),
      name: file.slice(5, -4),
      sql: await Bun.file(join(dir, file)).text(),
    })),
  );
}

async function ensureLedger(db: Db): Promise<void> {
  await db.sql.unsafe(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version CHAR(4) NOT NULL PRIMARY KEY, name VARCHAR(120) NOT NULL, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)",
  );
}

/** Returns migrations that have not been applied yet. */
export async function pendingMigrations(db: Db, dir = MIGRATIONS_DIR): Promise<Migration[]> {
  await ensureLedger(db);
  const rows: { version: string }[] = await db.sql`SELECT version FROM schema_migrations`;
  const applied = new Set(rows.map((r) => r.version.trim()));
  return (await loadMigrations(dir)).filter((m) => !applied.has(m.version));
}

/**
 * Applies every pending migration. PostgreSQL and SQLite run each file in a transaction;
 * MySQL auto-commits DDL, so a failed file there must be repaired manually.
 * @returns versions applied by this call.
 * @throws the first failing statement's error, annotated with the migration name.
 */
export async function migrate(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  const applied: string[] = [];
  for (const m of await pendingMigrations(db, dir)) {
    try {
      await db.sql.begin(async (tx) => {
        for (const statement of splitStatements(m.sql)) await tx.unsafe(statement);
        await tx`INSERT INTO schema_migrations (version, name) VALUES (${m.version}, ${m.name})`;
      });
    } catch (error) {
      throw new Error(`Migration ${m.version}_${m.name} failed: ${(error as Error).message}`, {
        cause: error,
      });
    }
    applied.push(m.version);
  }
  return applied;
}
