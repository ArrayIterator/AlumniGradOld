/**
 * Global search across articles, events and jobs.
 *
 * Portable full-text search (SKILL §6): matching runs against the tokenized
 * `search_index` table (migration 0003) instead of native per-engine FTS.
 * SQLite FTS5, PostgreSQL `tsvector`/GIN and MySQL `FULLTEXT` differ in DDL,
 * query syntax, tokenization and ranking, so a native implementation would
 * need three DDL variants, three query variants and engine-specific triggers
 * — and two of the three engines cannot be exercised by the test suite. The
 * token table is one DDL, one query shape and one ranking rule on every
 * engine (see `src/server/content/search-index.ts` for the decision and the
 * index maintenance contract). A query must contain ALL of its tokens in one
 * entity; hits rank by total field weight (title 3, excerpt/summary/company
 * 2, body 1), then by recency within their type. Queries that tokenize to
 * nothing (a lone "%", "_", …) cannot use the index and fall back to the
 * escaped `LIKE … ESCAPE '!'` path, preserving literal-wildcard semantics.
 */
import { type Db, fromDbTime, likeEscape, toNumber } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import { translateModuleMessage } from "./careers";
import {
  indexEntity,
  type SearchIndexHit,
  type SearchIndexType,
  searchIndexed,
  syncSearchIndex,
  tokenize,
} from "./search-index";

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
  if (cursor === null || cursor === undefined || cursor === "") {
    return 0;
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    const offset = (parsed as { offset?: unknown }).offset;
    if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
      throw new Error("bad cursor");
    }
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
 * Re-indexes one entity in the shared search index. Exported for the article
 * and job write paths; events have no server write path and are picked up by
 * {@link syncSearchIndex} instead.
 */
export async function reindexSearchEntity(
  db: Db,
  entityType: SearchIndexType,
  entityId: string,
  fields: { text: string | null; weight: number }[],
): Promise<void> {
  await indexEntity(db, entityType, entityId, fields);
}

/** One row fetched for a hit, before it is shaped into a {@link SearchHit}. */
interface FetchedHit {
  hit: SearchHit;
  /** FTS score; `0` for LIKE-fallback hits, which rank by recency only. */
  score: number;
}

/**
 * Searches published articles, published events and open jobs for a term.
 * @param term - raw user input; tokens are matched exactly, LIKE wildcards in
 *   it are escaped and never interpreted, and SQL metacharacters are bound
 *   parameters, never interpolated SQL.
 * @param types - entity kinds to include; defaults to all three.
 * @param limit - page size, capped at {@link SEARCH_MAX_LIMIT}.
 * @param cursor - opaque cursor from a previous page.
 * @param locale - effective locale for error messages.
 * @returns hits ordered by type rank, then FTS score, then recency, plus
 *   `nextCursor` (`null` at the end).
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
  if (trimmed.length === 0) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "search.emptyQuery", locale),
      { field: "q" },
    );
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_MAX_LIMIT) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "search.invalidLimit", locale),
      { field: "limit" },
    );
  }
  const wanted = new Set(types ?? SEARCH_TYPES);
  const tokens = tokenize(trimmed);
  const offset = await decodeSearchCursor(db, cursor, locale);
  const fetched: FetchedHit[] = [];

  if (tokens.length > 0) {
    await syncSearchIndex(db, [...wanted] as SearchIndexType[]);
    if (wanted.has("article")) {
      fetched.push(...(await searchArticlesIndexed(db, tokens)));
    }
    if (wanted.has("event")) {
      fetched.push(...(await searchEventsIndexed(db, tokens)));
    }
    if (wanted.has("job")) {
      fetched.push(...(await searchJobsIndexed(db, tokens)));
    }
  } else {
    // No tokens (a lone "%", "_" or other punctuation): the index cannot
    // match, so fall back to literal LIKE matching.
    const pattern = `%${likeEscape(trimmed.toLowerCase())}%`;
    if (wanted.has("article")) {
      fetched.push(...(await searchArticlesLike(db, pattern)));
    }
    if (wanted.has("event")) {
      fetched.push(...(await searchEventsLike(db, pattern)));
    }
    if (wanted.has("job")) {
      fetched.push(...(await searchJobsLike(db, pattern)));
    }
  }

  fetched.sort(
    (a, b) =>
      a.hit.rank - b.hit.rank ||
      b.score - a.score ||
      (b.hit.publishedAt ?? "").localeCompare(a.hit.publishedAt ?? "") ||
      b.hit.id.localeCompare(a.hit.id),
  );
  const total = toNumber(fetched.length);
  const page = fetched.slice(offset, offset + limit).map((f) => f.hit);
  const nextOffset = offset + limit;
  return {
    items: page,
    total,
    nextCursor: nextOffset < total ? encodeSearchCursor(nextOffset) : null,
  };
}

/** Fetches visible article rows for scored index hits, preserving their scores. */
async function searchArticlesIndexed(db: Db, tokens: string[]): Promise<FetchedHit[]> {
  const scored = await searchIndexed(db, "article", tokens);
  return fetchArticles(db, scored);
}

/** Fetches visible event rows for scored index hits, preserving their scores. */
async function searchEventsIndexed(db: Db, tokens: string[]): Promise<FetchedHit[]> {
  const scored = await searchIndexed(db, "event", tokens);
  if (scored.length === 0) {
    return [];
  }
  const ids = scored.map((s) => s.entityId);
  const rows = await db.sql`SELECT id, title, summary, slug, starts_at FROM events
    WHERE status = 'published' AND id IN ${db.sql(ids)}`;
  return toEventHits(rows as Record<string, unknown>[], scored);
}

/** Fetches open job rows for scored index hits, preserving their scores. */
async function searchJobsIndexed(db: Db, tokens: string[]): Promise<FetchedHit[]> {
  const scored = await searchIndexed(db, "job", tokens);
  if (scored.length === 0) {
    return [];
  }
  const ids = scored.map((s) => s.entityId);
  const rows = await db.sql`SELECT id, title, company, posted_at FROM jobs
    WHERE status = 'open' AND id IN ${db.sql(ids)}`;
  return toJobHits(rows as Record<string, unknown>[], scored);
}

/** Fetches visible article rows for scored index hits. */
async function fetchArticles(db: Db, scored: SearchIndexHit[]): Promise<FetchedHit[]> {
  if (scored.length === 0) {
    return [];
  }
  const ids = scored.map((s) => s.entityId);
  const rows = await db.sql`SELECT a.*, u.display_name AS author_name FROM articles a
    LEFT JOIN users u ON u.id = a.author_id
    WHERE a.id IN ${db.sql(ids)} AND a.status IN ('published', 'scheduled')
      AND a.published_at IS NOT NULL`;
  const byId = new Map((rows as Record<string, unknown>[]).map((r) => [String(r.id), r]));
  return scored
    .map((s) => ({ row: byId.get(s.entityId), score: s.score }))
    .filter((e): e is { row: Record<string, unknown>; score: number } => e.row !== undefined)
    .map(({ row, score }) => ({
      score,
      hit: {
        type: "article" as const,
        id: String(row.id),
        title: String(row.title),
        excerpt: (row.excerpt as string | null) ?? null,
        url:
          row.article_type === "announcement"
            ? `/announcements/${row.slug}`
            : `/${row.article_type}/${row.slug}`,
        rank: TYPE_RANK.article,
        publishedAt: fromDbTime(row.published_at),
      },
    }));
}

/** Shapes event rows into hits, dropping rows the visibility filter removed. */
function toEventHits(rows: Record<string, unknown>[], scored: SearchIndexHit[]): FetchedHit[] {
  const scoreById = new Map(scored.map((s) => [s.entityId, s.score]));
  return rows.map((r) => ({
    score: scoreById.get(String(r.id)) ?? 0,
    hit: {
      type: "event" as const,
      id: String(r.id),
      title: String(r.title),
      excerpt: (r.summary as string | null) ?? null,
      url: `/events/${r.slug}`,
      rank: TYPE_RANK.event,
      publishedAt: fromDbTime(r.starts_at),
    },
  }));
}

/** Shapes job rows into hits, dropping rows the visibility filter removed. */
function toJobHits(rows: Record<string, unknown>[], scored: SearchIndexHit[]): FetchedHit[] {
  const scoreById = new Map(scored.map((s) => [s.entityId, s.score]));
  return rows.map((r) => ({
    score: scoreById.get(String(r.id)) ?? 0,
    hit: {
      type: "job" as const,
      id: String(r.id),
      title: String(r.title),
      excerpt: String(r.company),
      url: `/careers/jobs/${r.id}`,
      rank: TYPE_RANK.job,
      publishedAt: fromDbTime(r.posted_at),
    },
  }));
}

/** LIKE fallback for articles (zero-token queries only). */
async function searchArticlesLike(db: Db, pattern: string): Promise<FetchedHit[]> {
  const rows = await db.sql`SELECT id, title, excerpt, slug, article_type, published_at FROM articles
    WHERE status IN ('published', 'scheduled') AND published_at IS NOT NULL
      AND (LOWER(title) LIKE ${pattern} ESCAPE '!' OR LOWER(body) LIKE ${pattern} ESCAPE '!')
    ORDER BY published_at DESC, id DESC`;
  return (rows as Record<string, unknown>[]).map((r) => ({
    score: 0,
    hit: {
      type: "article" as const,
      id: String(r.id),
      title: String(r.title),
      excerpt: (r.excerpt as string | null) ?? null,
      url: r.article_type === "announcement" ? `/announcements/${r.slug}` : `/${r.article_type}/${r.slug}`,
      rank: TYPE_RANK.article,
      publishedAt: fromDbTime(r.published_at),
    },
  }));
}

/** LIKE fallback for events (zero-token queries only). */
async function searchEventsLike(db: Db, pattern: string): Promise<FetchedHit[]> {
  const rows = await db.sql`SELECT id, title, summary, slug, starts_at FROM events
    WHERE status = 'published'
      AND (LOWER(title) LIKE ${pattern} ESCAPE '!' OR LOWER(summary) LIKE ${pattern} ESCAPE '!')
    ORDER BY starts_at DESC, id DESC`;
  return toEventHits(rows as Record<string, unknown>[], []);
}

/** LIKE fallback for jobs (zero-token queries only). */
async function searchJobsLike(db: Db, pattern: string): Promise<FetchedHit[]> {
  const rows = await db.sql`SELECT id, title, company, posted_at FROM jobs
    WHERE status = 'open'
      AND (LOWER(title) LIKE ${pattern} ESCAPE '!' OR LOWER(company) LIKE ${pattern} ESCAPE '!')
    ORDER BY posted_at DESC, id DESC`;
  return toJobHits(rows as Record<string, unknown>[], []);
}
