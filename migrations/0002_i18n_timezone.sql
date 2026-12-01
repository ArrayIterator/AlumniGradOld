-- AlumniGrad — i18n & timezone schema (migration 0002)
--
-- Targets: MySQL 8.0.16+/MariaDB 10.5+, PostgreSQL 13+, SQLite 3.35+ (PRAGMA foreign_keys = ON).
-- Portability rules (same as 0001):
--   * Primary keys are application-generated UUIDv7 strings: CHAR(36). No AUTO_INCREMENT / SERIAL.
--   * Enumerations are VARCHAR + CHECK (no ENUM types). Booleans are SMALLINT 0/1 + CHECK.
--   * Structured payloads are TEXT holding JSON (validated in the application layer).
--   * Timestamps are TIMESTAMP in UTC; DEFAULT CURRENT_TIMESTAMP only, updates set by the app.
--   * Identifiers are lowercase snake_case and avoid reserved words in all three engines.
--   * `translations.source_key` is VARCHAR(500), not TEXT: MySQL cannot put a TEXT column in a
--     UNIQUE key, and gettext source keys are short strings. `translations.value` stays TEXT.
--   * ALTER TABLE … ADD COLUMN uses a plain literal DEFAULT only: SQLite forbids CHECK,
--     UNIQUE and non-constant defaults in ADD COLUMN, and the same statement must run on all
--     three engines. The columns are therefore nullable-with-default; the application treats
--     a NULL as the default (`Asia/Jakarta` / `id`) via COALESCE, and new rows always carry
--     an explicit value. If a column already exists (re-running a partially applied
--     migration by hand), the statement errors — migrations run exactly once via the migrator.
--   * `content_translations` is polymorphic (`entity_type`, `entity_id`): it has no foreign
--     key to a single table because one row may translate an article, a page, an
--     announcement, an agenda item or an event. Referential cleanup is the application's job
--     (delete a content item's translations when the item is deleted).

--   * `translations` is the admin-override table for every locale, including `en`:
--     English strings are not special — an `en` row can be overridden exactly like an
--     `id` row. Each row carries BOTH the shipped default and the current value:
--     `default_value` is the value the key ships with (core bundle, theme bundle, or
--     the raw source key when no bundle translates it) and never changes except when
--     a new bundle is scanned in; `value` is the text actually rendered. `is_override`
--     is 1 exactly when an admin has changed `value` away from `default_value`
--     (including for `en`), and 0 otherwise, so the UI can filter All /
--     Untranslated / Overridden and offer Reset per-row (set `value = default_value`,
--     `is_override = 0`) or Reset All per locale/domain. The application layer keeps
--     the three columns consistent on every save/reset; the CHECK below only guards
--     the flag's range, because a portable CHECK cannot compare two TEXT columns
--     across all three engines in an ALTER-safe way.
--   * `articles` keeps its UNIQUE (article_type, slug): per-locale slugs live in
--     `content_translations` (UNIQUE (entity_type, locale, slug)), so the articles
--     constraint never blocks multi-locale content. Removing it would need a table
--     rebuild, which is not portable in one migration file (PostgreSQL refuses
--     DROP TABLE while `article_terms` / `announcement_targets` reference it,
--     MySQL needs named-constraint handling, SQLite needs a rebuild) — so it stays.
--   * `tickets.order_item_id` likewise has no FK added here: `ALTER TABLE … ADD
--     CONSTRAINT` is not supported by SQLite, so a single portable file cannot add
--     it. Referential integrity for that column is enforced in the application
--     layer where tickets are issued (see `src/server/content/events.ts` /
--     ticket issuance), and a future engine-specific migration may add the FK.

-- ───────────────────────────── Translations ─────────────────────────────

CREATE TABLE translations (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  locale            CHAR(5)      NOT NULL,
  domain            VARCHAR(64)  NOT NULL,
  context           VARCHAR(64)  NOT NULL DEFAULT '',
  source_key        VARCHAR(500) NOT NULL,
  default_value     TEXT         NOT NULL,
  value             TEXT         NOT NULL,
  is_override       SMALLINT     NOT NULL DEFAULT 0 CHECK (is_override IN (0, 1)),
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (locale, domain, context, source_key)
);
CREATE INDEX idx_translations_locale ON translations (locale);
CREATE INDEX idx_translations_domain ON translations (locale, domain);

CREATE TABLE content_translations (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  entity_type       VARCHAR(16)  NOT NULL
                    CHECK (entity_type IN ('article', 'page', 'announcement', 'agenda', 'event')),
  entity_id         CHAR(36)     NOT NULL,
  locale            CHAR(5)      NOT NULL,
  title             VARCHAR(255) NOT NULL,
  slug              VARCHAR(191) NOT NULL,
  excerpt           TEXT,
  body_html         TEXT,
  seo_meta          TEXT,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (entity_type, locale, slug),
  UNIQUE (entity_type, entity_id, locale)
);
CREATE INDEX idx_content_translations_entity ON content_translations (entity_type, entity_id);

-- ───────────────────────────── Timezone & locale on identities ─────────────────────────────
-- Hierarchical resolution (SKILL.md §3): a personal `timezone` / `preferred_locale` on
-- `users` or `members` overrides the institutional `default_timezone` / `default_locale`
-- settings; a missing or invalid stored value falls back to the setting, then to
-- `Asia/Jakarta` / `id` in code.

ALTER TABLE users ADD COLUMN timezone VARCHAR(64) DEFAULT 'Asia/Jakarta';
ALTER TABLE users ADD COLUMN preferred_locale VARCHAR(5) DEFAULT 'id';
ALTER TABLE members ADD COLUMN timezone VARCHAR(64) DEFAULT 'Asia/Jakarta';
ALTER TABLE members ADD COLUMN preferred_locale VARCHAR(5) DEFAULT 'id';

-- ───────────────────────────── Observability & analytics ─────────────────────────────

CREATE TABLE system_error_logs (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  level             VARCHAR(16)  NOT NULL DEFAULT 'error'
                    CHECK (level IN ('error', 'warning', 'info')),
  message           TEXT         NOT NULL,
  stack_trace       TEXT,
  context           TEXT,
  correlation_id    VARCHAR(40),
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_system_error_logs_created ON system_error_logs (created_at);
CREATE INDEX idx_system_error_logs_level ON system_error_logs (level, created_at);

CREATE TABLE http_access_logs (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  method            VARCHAR(8)   NOT NULL,
  path              VARCHAR(500) NOT NULL,
  status_code       INTEGER      NOT NULL,
  duration_ms       INTEGER      NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  ip                VARCHAR(45),
  user_agent        VARCHAR(255),
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_http_access_logs_created ON http_access_logs (created_at);
CREATE INDEX idx_http_access_logs_path ON http_access_logs (path, created_at);

CREATE TABLE mcp_execution_logs (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  declaration_id    CHAR(36)     REFERENCES mcp_declarations (id) ON DELETE SET NULL,
  client_id         VARCHAR(64)  REFERENCES oauth_clients (id) ON DELETE SET NULL,
  status            VARCHAR(16)  NOT NULL DEFAULT 'ok'
                    CHECK (status IN ('ok', 'error', 'denied', 'approval_required')),
  duration_ms       INTEGER      NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  error_message     TEXT,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_mcp_execution_logs_created ON mcp_execution_logs (created_at);
CREATE INDEX idx_mcp_execution_logs_declaration ON mcp_execution_logs (declaration_id, created_at);

CREATE TABLE analytics_daily (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  date              CHAR(10)     NOT NULL,
  metric            VARCHAR(64)  NOT NULL,
  value             BIGINT       NOT NULL DEFAULT 0,
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (date, metric)
);
