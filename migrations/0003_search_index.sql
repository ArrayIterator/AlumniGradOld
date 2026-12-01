-- AlumniGrad — portable full-text search index (migration 0003)
--
-- Targets: MySQL 8.0.16+/MariaDB 10.5+, PostgreSQL 13+, SQLite 3.35+ (PRAGMA foreign_keys = ON).
-- Portability rules (same as 0001/0002): primary keys are application-generated
-- UUIDv7 strings (CHAR(36)); enumerations are VARCHAR + CHECK; booleans are
-- SMALLINT 0/1 + CHECK; no AUTO_INCREMENT / SERIAL / ENUM.
--
-- Design decision (SKILL §6): search uses a portable tokenized index table
-- instead of native per-engine FTS. SQLite FTS5, PostgreSQL `tsvector`/GIN and
-- MySQL `FULLTEXT` differ in DDL, query syntax, tokenization and ranking, so a
-- native implementation would need three DDL variants, three query variants and
-- engine-specific triggers to stay in sync — and two of the three engines cannot
-- be exercised by the test suite here (no live PostgreSQL/MySQL). The token
-- table below is one DDL, one query shape and one ranking rule on every engine:
--
--   * `search_index` holds one row per (entity, token) with a field weight
--     (title 3, excerpt/summary/company 2, body 1). Tokens are lower-cased,
--     Unicode letter/digit runs of length 2..64, HTML stripped, de-duplicated
--     per entity (see `src/server/content/search-index.ts`).
--   * A query tokenizes the user term the same way and requires ALL tokens to
--     be present for an entity (`HAVING COUNT(DISTINCT token) = <n>`), ranked
--     by `SUM(weight)` (title match outranks body match), then recency.
--   * The index is maintained by the application: `saveArticle` and `createJob`
--     re-index on write, and `syncSearchIndex` rebuilds a type when its row
--     count (or orphan count) disagrees with the source table — this covers
--     rows written outside the API (events have no server write path, and
--     tests/fixtures insert directly). The index never stores visibility:
--     search joins the source table and applies the usual status filter, so a
--     draft/unpublished row can never leak through a stale index entry.
--   * Queries that tokenize to zero tokens (a lone "%", "_", etc.) cannot use
--     the index and fall back to the escaped `LIKE … ESCAPE '!'` path, which
--     preserves the old literal-wildcard semantics for those inputs.
--   * No foreign key from `search_index` to a single table: one index row may
--     point at an article, an event or a job. Orphan rows are harmless (the
--     search join never returns them) and are removed by the next sync.

CREATE TABLE search_index (
  entity_type       VARCHAR(16)  NOT NULL
                    CHECK (entity_type IN ('article', 'event', 'job')),
  entity_id         CHAR(36)     NOT NULL,
  token             VARCHAR(64)  NOT NULL,
  weight            SMALLINT     NOT NULL CHECK (weight IN (1, 2, 3)),
  PRIMARY KEY (entity_type, entity_id, token)
);
CREATE INDEX idx_search_index_token ON search_index (token, entity_type);
CREATE INDEX idx_search_index_entity ON search_index (entity_type, entity_id);
