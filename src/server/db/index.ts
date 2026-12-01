/**
 * Portable database access over `Bun.SQL`, which speaks SQLite, PostgreSQL and MySQL/MariaDB
 * with one tagged-template API. Queries must stay within the portable subset documented in
 * `migrations/0001_baseline.sql`; values are always bound parameters, never interpolated SQL.
 */
import { SQL } from "bun";

/** Supported database engines. */
export type Dialect = "sqlite" | "postgres" | "mysql";

/** An open connection pool plus the engine it talks to. */
export interface Db {
  readonly sql: SQL;
  readonly dialect: Dialect;
  /** Closes every pooled connection. */
  close(): Promise<void>;
}

/**
 * Detects the engine from a connection URL.
 * @throws when the scheme is not supported.
 */
export function dialectOf(url: string): Dialect {
  if (url === ":memory:" || url.startsWith("sqlite:") || url.startsWith("file:")) return "sqlite";
  if (url.startsWith("postgres://") || url.startsWith("postgresql://")) return "postgres";
  if (url.startsWith("mysql://") || url.startsWith("mariadb://")) return "mysql";
  throw new Error(`Unsupported DATABASE_URL scheme: ${url.split(":")[0]}`);
}

/**
 * Opens a database. SQLite connections enable foreign keys and WAL; MySQL sessions are pinned to UTC.
 * @param url - `sqlite://path/to.db`, `:memory:`, `postgres://…` or `mysql://…`.
 */
export async function openDatabase(url: string): Promise<Db> {
  const dialect = dialectOf(url);
  const normalized = dialect === "mysql" ? url.replace(/^mariadb:/, "mysql:") : url;
  const sql =
    dialect === "sqlite"
      ? new SQL({
          adapter: "sqlite",
          filename: url === ":memory:" ? ":memory:" : url.replace(/^sqlite:\/\//, ""),
        })
      : new SQL(normalized);
  if (dialect === "sqlite") {
    await sql`PRAGMA foreign_keys = ON`;
    if (url !== ":memory:") await sql`PRAGMA journal_mode = WAL`;
  } else if (dialect === "mysql") {
    await sql`SET time_zone = '+00:00'`;
  } else {
    await sql`SET TIME ZONE 'UTC'`;
  }
  return { sql, dialect, close: () => sql.close() };
}

/** Formats a date as the portable UTC `YYYY-MM-DD HH:MM:SS` literal accepted by all three engines. */
export const toDbTime = (date: Date): string => date.toISOString().slice(0, 19).replace("T", " ");

/**
 * Normalizes a TIMESTAMP column (a `Date` on PostgreSQL/MySQL, a UTC string on SQLite) to ISO-8601.
 * @returns ISO string, or `null` for SQL NULL.
 */
export function fromDbTime(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value);
  return new Date(text.includes("T") ? text : `${text.replace(" ", "T")}Z`).toISOString();
}

/** Converts COUNT/BIGINT results (string or bigint on PostgreSQL) to a JS number. */
export const toNumber = (value: unknown): number => Number(value ?? 0);

/** Escapes `%`, `_` and `!` for use with `LIKE … ESCAPE '!'`. */
export const likeEscape = (term: string): string => term.replace(/[!%_]/g, (c) => `!${c}`);

/** Generates a time-ordered UUIDv7 primary key. */
export const newId = (): string => Bun.randomUUIDv7();
