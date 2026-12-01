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
  if (url === ":memory:" || url.startsWith("sqlite:") || url.startsWith("file:")) {
    return "sqlite";
  }
  if (url.startsWith("postgres://") || url.startsWith("postgresql://")) {
    return "postgres";
  }
  if (url.startsWith("mysql://") || url.startsWith("mariadb://")) {
    return "mysql";
  }
  throw new Error(`Unsupported DATABASE_URL scheme: ${url.split(":")[0]}`);
}

/**
 * Opens a database. SQLite enables foreign keys and WAL; PostgreSQL connections use UTC; MySQL must run in UTC.
 *
 * PostgreSQL never uses named prepared statements (`prepare: false`): a transaction-mode
 * pooler (PgBouncer/Supavisor — for example the Supabase transaction pooler URL on port
 * 6543, which is the connection string the Supabase dashboard shows first) reuses server
 * connections across sessions without `DISCARD ALL`, so a named statement prepared by one
 * session collides with the next session's identical statement and the query fails with
 * `prepared statement "PSELECT …$0" already exists`. On Vercel this killed boot itself,
 * because the very first migration query prepares that statement. Unnamed statements keep
 * tagged-template values as bound parameters (still injection-safe); queries are just
 * parsed and planned again on every run, and are not pipelined.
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
      : new SQL({
          url: normalized,
          ...(dialect === "postgres" ? { connection: { TimeZone: "UTC" }, prepare: false } : {}),
        });
  if (dialect === "sqlite") {
    await sql`PRAGMA foreign_keys = ON`;
    if (url !== ":memory:") {
      await sql`PRAGMA journal_mode = WAL`;
    }
  } else if (dialect === "mysql") {
    // Bun.SQL cannot run per-connection setup on pooled MySQL connections, so require a UTC server.
    const [row] = await sql`SELECT TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS offset_s`;
    if (Number(row?.offset_s) !== 0) {
      await sql.close();
      throw new Error("MySQL time_zone must be UTC: set default-time-zone='+00:00' on the server");
    }
  }
  return { sql, dialect, close: () => sql.close() };
}

/**
 * Formats a date as the portable UTC `YYYY-MM-DD HH:MM:SS` literal accepted by all three
 * engines. Whole seconds only, deliberately: the migrations declare plain `TIMESTAMP`,
 * which is `TIMESTAMP(0)` on MySQL, and MySQL *rounds* a fractional-seconds value into a
 * `TIMESTAMP(0)` column (for example `10:02:15.789` is stored as `10:02:16`, silently and
 * without warning). A value rounded up by one second then fails an immediate
 * `published_at <= now` comparison, so a just-published article is invisible on MySQL
 * whenever the save instant's millisecond fraction is >= 500, while PostgreSQL and
 * SQLite preserve the fraction and always pass. Truncating here (never rounding up)
 * keeps stored timestamps identical on every engine.
 * @param date - instant to format (interpreted as UTC; the sub-second part is dropped).
 * @returns the UTC literal, for example `2026-12-01 08:30:00`.
 */
export const toDbTime = (date: Date): string => date.toISOString().slice(0, 19).replace("T", " ");

/**
 * Normalizes a TIMESTAMP column (a `Date` on PostgreSQL/MySQL, a UTC string on SQLite) to ISO-8601.
 * Accepts the whole-second DB literal `YYYY-MM-DD HH:MM:SS` written by {@link toDbTime} as well
 * as ISO 8601 strings, with or without fractional seconds (fractional literals still occur in
 * rows written before `toDbTime` dropped milliseconds, and on read from PostgreSQL).
 * @param value - raw column value.
 * @returns ISO 8601 UTC string with milliseconds, or `null` for SQL NULL.
 */
export function fromDbTime(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  const text = String(value);
  return new Date(text.includes("T") ? text : `${text.replace(" ", "T")}Z`).toISOString();
}

/** Converts COUNT/BIGINT results (string or bigint on PostgreSQL) to a JS number. */
export const toNumber = (value: unknown): number => Number(value ?? 0);

/** Escapes `%`, `_` and `!` for use with `LIKE … ESCAPE '!'`. */
export const likeEscape = (term: string): string => term.replace(/[!%_]/g, (c) => `!${c}`);

/** Generates a time-ordered UUIDv7 primary key. */
export const newId = (): string => Bun.randomUUIDv7();
