/**
 * Global search across articles, events and jobs.
 *
 * Portability note: there is no portable full-text search across SQLite, PostgreSQL and
 * MySQL — SQLite FTS5, PostgreSQL `tsvector` and MySQL `FULLTEXT` all differ in syntax,
 * ranking and indexing, and the baseline migration deliberately ships no FTS index. This
 * module therefore uses portable `LIKE … ESCAPE '!'` matching with the user term escaped
 * (`%`, `_` and `!` are literal), lower-cased on both sides. Results are ranked by entity
 * type (articles, then events, then jobs) and by recency within a type. A native FTS
 * index per engine is a documented future enhancement, not a silent fallback.
 */
import { type Db, fromDbTime, likeEscape, toNumber } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import { translateModuleMessage } from "./careers";

/** Entity kinds returned by {@link searchGlobal}. */
export const SEARCH_TYPES = ["article", "event", "job"] as const;
/** Searchable entity kind. */
export type SearchType = (typeof SEARCH_TYPES)[number];

/** One search hit. */
export interface SearchHit {
  type: SearchType;
  id: string;
  title: string;
  excerpt: string | null;
  url: string;
  /** Rank within the type ordering: articles `0`, events `1`, jobs `2`. */
  rank: number;
  publishedAt: string | null;
}

/** Maximum results per search call. */
export const SEARCH_MAX_LIMIT = 100;

const TYPE_RANK: Record<SearchType, number> = { article: 0, event: 1, job: 2 };

/** Opaque offset cursor, base64url-encoded JSON. */
export function encodeSearchCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64url");
}

/**
 * Decodes an offset cursor.
 * @param db - database handle, used only to resolve the translated error message.
 * @param locale - effective locale for error messages.
 * @throws `invalidParams` when the cursor is malformed or the offset is negative.
 */
export async function decodeSearchCursor(
  db: Db,
  cursor: string | null | undefined,
  locale?: string,
): Promise<number> {
  if (cursor === null || cursor === undefined || cursor === "") return 0;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    const offset = (parsed as { offset?: unknown }).offset;
    if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) throw new Error("bad cursor");
    return offset;
  } catch {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "search.invalidCursor", locale),
      { field: "cursor" },
    );
  }
}

/**
 * Searches published articles, published events and open jobs for a term.
 * @param term - raw user input; LIKE wildcards in it are escaped, never interpreted.
 * @param types - entity kinds to include; defaults to all three.
 * @param limit - page size, capped at {@link SEARCH_MAX_LIMIT}.
 * @param cursor - opaque cursor from a previous page.
 * @param locale - effective locale for error messages.
 * @returns hits ordered by type rank then recency, plus `nextCursor` (`null` at the end).
 * @throws `invalidParams` for an empty term or a limit outside `1..100`.
 */
export async function searchGlobal(
  db: Db,
  term: string,
  types: SearchType[] | undefined,
  limit: number,
  cursor: string | null | undefined,
  locale?: string,
): Promise<{ items: SearchHit[]; total: number; nextCursor: string | null }> {
  const trimmed = term.trim();
  if (trimmed.length === 0)
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "search.emptyQuery", locale),
      { field: "q" },
    );
  if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_MAX_LIMIT)
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "search.invalidLimit", locale),
      { field: "limit" },
    );
  const wanted = new Set(types ?? SEARCH_TYPES);
  const pattern = `%${likeEscape(trimmed.toLowerCase())}%`;
  const offset = await decodeSearchCursor(db, cursor, locale);
  const hits: SearchHit[] = [];

  if (wanted.has("article")) {
    const rows = await db.sql`SELECT id, title, excerpt, slug, article_type, published_at FROM articles
      WHERE status IN ('published', 'scheduled') AND published_at IS NOT NULL
        AND (LOWER(title) LIKE ${pattern} ESCAPE '!' OR LOWER(body) LIKE ${pattern} ESCAPE '!')
      ORDER BY published_at DESC, id DESC`;
    for (const r of rows as Record<string, unknown>[])
      hits.push({
        type: "article",
        id: String(r.id),
        title: String(r.title),
        excerpt: (r.excerpt as string | null) ?? null,
        url: r.article_type === "announcement" ? `/announcements/${r.slug}` : `/${r.article_type}/${r.slug}`,
        rank: TYPE_RANK.article,
        publishedAt: fromDbTime(r.published_at),
      });
  }
  if (wanted.has("event")) {
    const rows = await db.sql`SELECT id, title, summary, slug, starts_at FROM events
      WHERE status = 'published'
        AND (LOWER(title) LIKE ${pattern} ESCAPE '!' OR LOWER(summary) LIKE ${pattern} ESCAPE '!')
      ORDER BY starts_at DESC, id DESC`;
    for (const r of rows as Record<string, unknown>[])
      hits.push({
        type: "event",
        id: String(r.id),
        title: String(r.title),
        excerpt: (r.summary as string | null) ?? null,
        url: `/events/${r.slug}`,
        rank: TYPE_RANK.event,
        publishedAt: fromDbTime(r.starts_at),
      });
  }
  if (wanted.has("job")) {
    const rows = await db.sql`SELECT id, title, company, posted_at FROM jobs
      WHERE status = 'open'
        AND (LOWER(title) LIKE ${pattern} ESCAPE '!' OR LOWER(company) LIKE ${pattern} ESCAPE '!')
      ORDER BY posted_at DESC, id DESC`;
    for (const r of rows as Record<string, unknown>[])
      hits.push({
        type: "job",
        id: String(r.id),
        title: String(r.title),
        excerpt: String(r.company),
        url: `/careers/jobs/${r.id}`,
        rank: TYPE_RANK.job,
        publishedAt: fromDbTime(r.posted_at),
      });
  }

  hits.sort(
    (a, b) =>
      a.rank - b.rank || (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "") || b.id.localeCompare(a.id),
  );
  const total = toNumber(hits.length);
  const page = hits.slice(offset, offset + limit);
  const nextOffset = offset + limit;
  return {
    items: page,
    total,
    nextCursor: nextOffset < total ? encodeSearchCursor(nextOffset) : null,
  };
}
