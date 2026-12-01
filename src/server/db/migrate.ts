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
 * Splits a migration into executable statements, dropping `--` line comments and
 * block comments. The scan is quote-aware: a `;` inside a single-quoted
 * string (with doubled-quote escapes), a double-quoted identifier, a backticked identifier,
 * or a PostgreSQL dollar-quoted body never splits a statement, and neither
 * does a `--` inside a string.
 * @returns non-empty statements without their trailing semicolon.
 */
export function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i] as string;
    const next = sql[i + 1] as string;
    // Line comment: skip to (not including) the newline.
    if (ch === "-" && next === "-") {
      while (i < n && sql[i] !== "\n") {
        i++;
      }
      continue;
    }
    // Block comment: skip to the closing */.
    if (ch === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    // Single-quoted string literal: copy verbatim, honouring '' escapes.
    if (ch === "'") {
      current += ch;
      i++;
      while (i < n) {
        current += sql[i] as string;
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            current += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    // Double-quoted identifier or backticked identifier: copy verbatim.
    if (ch === '"' || ch === "`") {
      const quote = ch;
      current += ch;
      i++;
      while (i < n && sql[i] !== quote) {
        current += sql[i] as string;
        i++;
      }
      if (i < n) {
        current += sql[i] as string;
        i++;
      }
      continue;
    }
    // PostgreSQL dollar-quoted body ($$…$$ or $tag$…$tag$): copy verbatim.
    if (ch === "$") {
      const tag = /^\$[A-Za-z_][A-Za-z0-9_]*\$|^\$\$/.exec(sql.slice(i));
      if (tag) {
        const open = tag[0];
        const end = sql.indexOf(open, i + open.length);
        const stop = end === -1 ? n : end + open.length;
        current += sql.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (ch === ";") {
      if (current.trim()) {
        statements.push(current.trim());
      }
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  if (current.trim()) {
    statements.push(current.trim());
  }
  return statements;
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
        for (const statement of splitStatements(m.sql)) {
          await tx.unsafe(statement);
        }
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
