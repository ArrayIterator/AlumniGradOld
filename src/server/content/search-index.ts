/**
 * Portable full-text search index.
 *
 * One token table (`search_index`, migration 0003) serves all three engines
 * instead of native FTS: SQLite FTS5, PostgreSQL `tsvector`/GIN and MySQL
 * `FULLTEXT` differ in DDL, query syntax, tokenization and ranking, so a
 * native implementation would need three DDL variants, three query variants
 * and engine-specific triggers — and two of the three engines cannot be
 * exercised by the test suite (no live PostgreSQL/MySQL). This module is the
 * single code path for callers: tokenize, index, sync and match all behave
 * identically on SQLite, PostgreSQL and MySQL, because every query below is
 * plain portable SQL with bound parameters.
 */
import type { Db } from "../db";

/** Entity kinds that can appear in the search index. */
export const SEARCH_INDEX_TYPES = ["article", "event", "job"] as const;
/** Entity kind stored in `search_index.entity_type`. */
export type SearchIndexType = (typeof SEARCH_INDEX_TYPES)[number];

/** Field weights: a title match outranks an excerpt match, which outranks a body match. */
export const SEARCH_FIELD_WEIGHTS = { title: 3, excerpt: 2, body: 1 } as const;

/** Longest token stored (`search_index.token` is `VARCHAR(64)`). */
export const SEARCH_TOKEN_MAX_LENGTH = 64;
/** Shortest token kept; single characters are noise in every supported locale. */
export const SEARCH_TOKEN_MIN_LENGTH = 2;
/** Most tokens taken from one query; longer queries are truncated, never rejected. */
export const SEARCH_TOKEN_MAX_COUNT = 32;

/** One scored entity returned by {@link searchIndexed}. */
export interface SearchIndexHit {
  /** Source row id. */
  entityId: string;
  /** `SUM(weight)` over the matched tokens; higher is more relevant. */
  score: number;
}

/** One weighted text field to index for an entity. */
export interface IndexField {
  /** Raw text; HTML tags are stripped before tokenizing. */
  text: string | null;
  /** Field weight from {@link SEARCH_FIELD_WEIGHTS}. */
  weight: number;
}

/**
 * Tokenizes text the same way for indexing and for queries, so a query token
 * can only match an index token produced from the same input.
 *
 * HTML tags are stripped first (article bodies are stored as sanitized HTML),
 * text is lower-cased, then Unicode letter/digit runs are kept. Tokens shorter
 * than {@link SEARCH_TOKEN_MIN_LENGTH} or longer than
 * {@link SEARCH_TOKEN_MAX_LENGTH} are dropped, and duplicates are removed.
 * @param text - raw text, or `null` for a missing field.
 * @returns de-duplicated tokens in first-seen order, at most {@link SEARCH_TOKEN_MAX_COUNT}.
 */
export function tokenize(text: string | null): string[] {
  if (text === null) {
    return [];
  }
  const plain = text.replace(/<[^>]*>/g, " ");
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const match of plain.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (match.length < SEARCH_TOKEN_MIN_LENGTH || match.length > SEARCH_TOKEN_MAX_LENGTH) {
      continue;
    }
    if (seen.has(match)) {
      continue;
    }
    seen.add(match);
    tokens.push(match);
    if (tokens.length >= SEARCH_TOKEN_MAX_COUNT) {
      break;
    }
  }
  return tokens;
}

/**
 * Re-indexes one entity: deletes its old rows, then inserts one row per token
 * with the highest weight among the fields the token appears in.
 * @param db - database handle.
 * @param entityType - kind of entity being indexed.
 * @param entityId - source row id.
 * @param fields - weighted text fields; an entity with no tokens keeps no rows.
 */
export async function indexEntity(
  db: Db,
  entityType: SearchIndexType,
  entityId: string,
  fields: IndexField[],
): Promise<void> {
  await db.sql`DELETE FROM search_index WHERE entity_type = ${entityType} AND entity_id = ${entityId}`;
  const weights = new Map<string, number>();
  for (const field of fields) {
    for (const token of tokenize(field.text)) {
      const prev = weights.get(token) ?? 0;
      if (field.weight > prev) {
        weights.set(token, field.weight);
      }
    }
  }
  for (const [token, weight] of weights) {
    await db.sql`INSERT INTO search_index (entity_type, entity_id, token, weight)
      VALUES (${entityType}, ${entityId}, ${token}, ${weight})`;
  }
}

/**
 * Removes one entity from the index (called when its source row is deleted, or
 * before a re-index that will not re-add it).
 */
export async function removeFromSearchIndex(
  db: Db,
  entityType: SearchIndexType,
  entityId: string,
): Promise<void> {
  await db.sql`DELETE FROM search_index WHERE entity_type = ${entityType} AND entity_id = ${entityId}`;
}

/** Source-table shape each indexed type is read back from during a sync. */
interface IndexSource {
  /** Source table name. */
  table: string;
  /** Weighted fields, in source-column order. */
  fields: { column: string; weight: number }[];
}

/** How each indexed type is read back from its source table. */
const INDEX_SOURCES: Record<SearchIndexType, IndexSource> = {
  article: {
    table: "articles",
    fields: [
      { column: "title", weight: SEARCH_FIELD_WEIGHTS.title },
      { column: "excerpt", weight: SEARCH_FIELD_WEIGHTS.excerpt },
      { column: "body", weight: SEARCH_FIELD_WEIGHTS.body },
    ],
  },
  event: {
    table: "events",
    fields: [
      { column: "title", weight: SEARCH_FIELD_WEIGHTS.title },
      { column: "summary", weight: SEARCH_FIELD_WEIGHTS.excerpt },
    ],
  },
  job: {
    table: "jobs",
    fields: [
      { column: "title", weight: SEARCH_FIELD_WEIGHTS.title },
      { column: "company", weight: SEARCH_FIELD_WEIGHTS.excerpt },
    ],
  },
};

/**
 * Rebuilds the index for one type from its source table. All rows are read
 * back (not only visible ones — visibility is applied by the search query, so
 * a stale index row can never surface a draft), then re-indexed.
 * @returns number of source rows re-indexed.
 */
export async function rebuildSearchIndexType(db: Db, entityType: SearchIndexType): Promise<number> {
  const source = INDEX_SOURCES[entityType];
  const columns = source.fields.map((f) => f.column).join(", ");
  const rows = (await db.sql.unsafe(`SELECT id, ${columns} FROM ${source.table}`)) as Record<
    string,
    unknown
  >[];
  await db.sql`DELETE FROM search_index WHERE entity_type = ${entityType}`;
  for (const row of rows) {
    await indexEntity(
      db,
      entityType,
      String(row.id),
      source.fields.map((f) => ({ text: (row[f.column] as string | null) ?? null, weight: f.weight })),
    );
  }
  return rows.length;
}

/**
 * Safety net for rows written outside the API (events have no server write
 * path; tests and fixtures insert directly). For each requested type it
 * compares the source row count and the orphan index count against the index;
 * when either disagrees the type is rebuilt. Write paths (`saveArticle`,
 * `createJob`) re-index on save, so in normal operation this is a no-op of a
 * few indexed aggregate queries per search.
 * @param db - database handle.
 * @param types - entity kinds to check; defaults to all three.
 * @returns the kinds that were rebuilt (empty when the index was already in sync).
 */
export async function syncSearchIndex(
  db: Db,
  types: readonly SearchIndexType[] = SEARCH_INDEX_TYPES,
): Promise<SearchIndexType[]> {
  const rebuilt: SearchIndexType[] = [];
  for (const entityType of types) {
    const source = INDEX_SOURCES[entityType];
    const [sourceCount] = (await db.sql.unsafe(`SELECT COUNT(*) AS n FROM ${source.table}`)) as Record<
      string,
      unknown
    >[];
    const [indexCount] = await db.sql`SELECT COUNT(DISTINCT entity_id) AS n FROM search_index
      WHERE entity_type = ${entityType}`;
    const [orphanCount] = (await db.sql.unsafe(
      `SELECT COUNT(*) AS n FROM search_index WHERE entity_type = '${entityType}'
        AND entity_id NOT IN (SELECT id FROM ${source.table})`,
    )) as Record<string, unknown>[];
    if (Number(sourceCount?.n ?? 0) !== Number(indexCount?.n ?? 0) || Number(orphanCount?.n ?? 0) > 0) {
      await rebuildSearchIndexType(db, entityType);
      rebuilt.push(entityType);
    }
  }
  return rebuilt;
}

/**
 * Rebuilds the index for every type from the source tables.
 * @returns total source rows re-indexed.
 */
export async function rebuildSearchIndex(db: Db): Promise<number> {
  let total = 0;
  for (const entityType of SEARCH_INDEX_TYPES) {
    total += await rebuildSearchIndexType(db, entityType);
  }
  return total;
}

/**
 * Matches entities containing ALL of the given tokens, ranked by total weight.
 * The caller applies visibility/recency itself (the index stores no status),
 * so this only returns ids and scores.
 * @param db - database handle.
 * @param entityType - kind of entity to match.
 * @param tokens - de-duplicated query tokens from {@link tokenize}; an empty
 *   list matches nothing (callers fall back to `LIKE` for token-less queries).
 * @returns scored entity ids, best score first.
 */
export async function searchIndexed(
  db: Db,
  entityType: SearchIndexType,
  tokens: readonly string[],
): Promise<SearchIndexHit[]> {
  if (tokens.length === 0) {
    return [];
  }
  const rows = await db.sql`SELECT entity_id, SUM(weight) AS score FROM search_index
    WHERE entity_type = ${entityType} AND token IN ${db.sql([...tokens])}
    GROUP BY entity_id HAVING COUNT(DISTINCT token) = ${tokens.length}
    ORDER BY score DESC, entity_id DESC`;
  return (rows as Record<string, unknown>[]).map((r) => ({
    entityId: String(r.entity_id),
    score: Number(r.score ?? 0),
  }));
}
