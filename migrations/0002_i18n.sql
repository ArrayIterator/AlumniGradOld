-- AlumniGrad — migration 0002: internationalization (i18n) & theme translations.
--
-- Layered dictionary resolution (see SKILL.md §3):
--   1. `translations` admin overrides (this migration)
--   2. active theme bundle   themes/<slug>/locales/<locale>.json
--   3. core bundle           locales/<locale>.json
--   4. default locale / raw source key
-- `content_translations` stores per-locale variants of editorial content; the base row in
-- `articles` / `events` always holds the default-locale copy, so fallback is a LEFT JOIN miss.
-- Portable subset rules from 0001 apply unchanged.

-- ───────────────────────────── UI strings ─────────────────────────────

CREATE TABLE translations (
  id            CHAR(36)     NOT NULL PRIMARY KEY,
  locale        VARCHAR(11)  NOT NULL CHECK (locale GLOB '[a-z][a-z][a-z]?[-]*'),
  domain        VARCHAR(64)  NOT NULL DEFAULT 'core',
  context       VARCHAR(96)  NOT NULL DEFAULT '',
  source_key    TEXT         NOT NULL,
  plural_key    TEXT,
  value         TEXT         NOT NULL,
  value_plural  TEXT,
  updated_by    CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (locale, domain, context, source_key)
);
CREATE INDEX idx_translations_locale ON translations (locale, domain);

-- ─────────────────────────── Localized content ────────────────────────

CREATE TABLE content_translations (
  id            CHAR(36)     NOT NULL PRIMARY KEY,
  entity_type   VARCHAR(24)  NOT NULL CHECK (entity_type IN ('article', 'announcement', 'event')),
  entity_id     CHAR(36)     NOT NULL,
  locale        VARCHAR(11)  NOT NULL,
  title         VARCHAR(255) NOT NULL,
  slug          VARCHAR(191),
  excerpt       TEXT,
  body_html     TEXT,
  summary       VARCHAR(500),
  seo_meta      TEXT,
  updated_by    CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (entity_type, entity_id, locale),
  UNIQUE (entity_type, locale, slug)
);
CREATE INDEX idx_content_translations_entity ON content_translations (entity_type, entity_id);

-- ───────────────────────── Account preferences ────────────────────────
--
-- `preferred_locale` lives on each account row. The column is added to the portable baseline
-- (`migrations/0001_baseline.sql`) rather than via ALTER TABLE here because MySQL auto-commits
-- DDL and cannot roll a partially applied migration file back; keeping it in the baseline makes
-- fresh installs and upgrades identical on every engine.
