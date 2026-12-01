-- AlumniGrad — portable baseline schema (migration 0001)
--
-- Targets: MySQL 8.0.16+/MariaDB 10.5+, PostgreSQL 13+, SQLite 3.35+ (PRAGMA foreign_keys = ON).
-- Portability rules:
--   * Primary keys are application-generated UUIDv7 strings: CHAR(36). No AUTO_INCREMENT / SERIAL.
--   * Enumerations are VARCHAR + CHECK (no ENUM types). Booleans are SMALLINT 0/1 + CHECK.
--   * Structured payloads are TEXT holding JSON (validated in the application layer).
--   * Timestamps are TIMESTAMP in UTC; DEFAULT CURRENT_TIMESTAMP only, updates set by the app.
--   * Money is BIGINT in the smallest currency unit (IDR has no minor unit).
--   * Identifiers are lowercase snake_case and avoid reserved words in all three engines.
--   * `users` (internal staff + verified alumni) and `members` (external accounts) never share
--     credential, session or role tables; dual-owner tables use two nullable FKs + an XOR CHECK.
--   * MySQL forbids CHECK constraints on columns used by FK referential actions, so XOR-checked
--     owner columns use the default (RESTRICT) action; the account-deletion job removes those rows first.

-- ───────────────────────────── Identity ─────────────────────────────

CREATE TABLE users (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  email             VARCHAR(254) NOT NULL UNIQUE,
  username          VARCHAR(64)  NOT NULL UNIQUE,
  display_name      VARCHAR(160) NOT NULL,
  password_hash     VARCHAR(255),
  status            VARCHAR(16)  NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('active', 'pending', 'suspended', 'banned', 'archived', 'trash')),
  is_verified_alumni SMALLINT    NOT NULL DEFAULT 0 CHECK (is_verified_alumni IN (0, 1)),
  cohort_year       SMALLINT,
  major             VARCHAR(120),
  student_number    VARCHAR(40)  UNIQUE,
  company           VARCHAR(160),
  city              VARCHAR(120),
  country_code      CHAR(2),
  color_scheme      VARCHAR(8)   NOT NULL DEFAULT 'system' CHECK (color_scheme IN ('light', 'dark', 'system')),
  preferred_locale  VARCHAR(11),
  last_seen_at      TIMESTAMP,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_users_cohort ON users (cohort_year, major);

CREATE TABLE members (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  member_type       VARCHAR(16)  NOT NULL DEFAULT 'external' CHECK (member_type = 'external'),
  email             VARCHAR(254) NOT NULL UNIQUE,
  display_name      VARCHAR(160) NOT NULL,
  organization      VARCHAR(160),
  password_hash     VARCHAR(255),
  status            VARCHAR(16)  NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('active', 'pending', 'suspended', 'banned', 'archived', 'trash')),
  preferred_locale  VARCHAR(11),
  email_verified_at TIMESTAMP,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE roles (
  id          CHAR(36)    NOT NULL PRIMARY KEY,
  slug        VARCHAR(64) NOT NULL UNIQUE,
  name        VARCHAR(120) NOT NULL,
  is_system   SMALLINT    NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1))
);

CREATE TABLE role_grants (
  role_id     CHAR(36)    NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  grant_key   VARCHAR(96) NOT NULL,
  PRIMARY KEY (role_id, grant_key)
);

CREATE TABLE user_roles (
  user_id     CHAR(36) NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role_id     CHAR(36) NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE auth_identities (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  user_id           CHAR(36)     REFERENCES users (id),
  member_id         CHAR(36)     REFERENCES members (id),
  provider          VARCHAR(32)  NOT NULL CHECK (provider IN ('google', 'linkedin', 'github', 'microsoft', 'oidc')),
  provider_subject  VARCHAR(255) NOT NULL,
  email             VARCHAR(254),
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (provider, provider_subject),
  CHECK ((user_id IS NULL AND member_id IS NOT NULL) OR (user_id IS NOT NULL AND member_id IS NULL))
);

CREATE TABLE passkeys (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  user_id           CHAR(36)     REFERENCES users (id),
  member_id         CHAR(36)     REFERENCES members (id),
  credential_id     VARCHAR(512) NOT NULL UNIQUE,
  public_key        TEXT         NOT NULL,
  sign_count        BIGINT       NOT NULL DEFAULT 0,
  transports        VARCHAR(120),
  label             VARCHAR(120),
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at      TIMESTAMP,
  CHECK ((user_id IS NULL AND member_id IS NOT NULL) OR (user_id IS NOT NULL AND member_id IS NULL))
);

CREATE TABLE mfa_totp (
  user_id           CHAR(36)     NOT NULL PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  secret_encrypted  TEXT         NOT NULL,
  recovery_codes_hash TEXT       NOT NULL,
  confirmed_at      TIMESTAMP
);

CREATE TABLE sessions (
  id                CHAR(64)     NOT NULL PRIMARY KEY,
  scope             VARCHAR(8)   NOT NULL CHECK (scope IN ('users', 'members')),
  user_id           CHAR(36)     REFERENCES users (id),
  member_id         CHAR(36)     REFERENCES members (id),
  csrf_secret       CHAR(64)     NOT NULL,
  ip                VARCHAR(45),
  user_agent        VARCHAR(255),
  mfa_passed        SMALLINT     NOT NULL DEFAULT 0 CHECK (mfa_passed IN (0, 1)),
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at        TIMESTAMP    NOT NULL,
  CHECK ((scope = 'users' AND user_id IS NOT NULL AND member_id IS NULL)
      OR (scope = 'members' AND member_id IS NOT NULL AND user_id IS NULL))
);
CREATE INDEX idx_sessions_expiry ON sessions (expires_at);

CREATE TABLE password_resets (
  token_hash        CHAR(64)     NOT NULL PRIMARY KEY,
  user_id           CHAR(36)     REFERENCES users (id),
  member_id         CHAR(36)     REFERENCES members (id),
  expires_at        TIMESTAMP    NOT NULL,
  used_at           TIMESTAMP,
  CHECK ((user_id IS NULL AND member_id IS NOT NULL) OR (user_id IS NOT NULL AND member_id IS NULL))
);

-- ───────────────────────────── Platform ─────────────────────────────

CREATE TABLE settings (
  setting_key       VARCHAR(96)  NOT NULL PRIMARY KEY,
  setting_value     TEXT         NOT NULL,
  updated_by        CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE modules (
  module_key        VARCHAR(32)  NOT NULL PRIMARY KEY,
  is_enabled        SMALLINT     NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE themes (
  slug              VARCHAR(64)  NOT NULL PRIMARY KEY,
  name              VARCHAR(120) NOT NULL,
  version           VARCHAR(32)  NOT NULL,
  manifest          TEXT         NOT NULL,
  is_active         SMALLINT     NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  installed_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE audit_logs (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  actor_user_id     CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  action            VARCHAR(96)  NOT NULL,
  resource_type     VARCHAR(48)  NOT NULL,
  resource_id       VARCHAR(64),
  before_state      TEXT,
  after_state       TEXT,
  correlation_id    VARCHAR(40)  NOT NULL,
  ip                VARCHAR(45),
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_audit_created ON audit_logs (created_at);
CREATE INDEX idx_audit_resource ON audit_logs (resource_type, resource_id);

-- ───────────────────────────── Content & media ─────────────────────────────

CREATE TABLE media (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  storage_path      VARCHAR(255) NOT NULL UNIQUE,
  original_name     VARCHAR(255) NOT NULL,
  mime_type         VARCHAR(127) NOT NULL,
  media_type        VARCHAR(16)  NOT NULL CHECK (media_type IN ('images', 'documents', 'attachments')),
  upload_context    VARCHAR(16)  NOT NULL CHECK (upload_context IN ('article', 'certificate', 'attachment', 'document')),
  is_public         SMALLINT     NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
  byte_size         BIGINT       NOT NULL CHECK (byte_size >= 0),
  sha256            CHAR(64)     NOT NULL,
  width             INTEGER,
  height            INTEGER,
  alt_text          VARCHAR(500),
  variants          TEXT,
  uploaded_by       CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_media_type ON media (media_type, created_at);

CREATE TABLE articles (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  article_type      VARCHAR(16)  NOT NULL CHECK (article_type IN ('post', 'page', 'announcement')),
  title             VARCHAR(255) NOT NULL,
  slug              VARCHAR(191) NOT NULL,
  excerpt           TEXT,
  body              TEXT         NOT NULL,
  status            VARCHAR(16)  NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft', 'pending_review', 'published', 'scheduled', 'trash')),
  author_id         CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  cover_media_id    CHAR(36)     REFERENCES media (id) ON DELETE SET NULL,
  seo_title         VARCHAR(160),
  seo_description   VARCHAR(320),
  canonical_url     VARCHAR(500),
  noindex           SMALLINT     NOT NULL DEFAULT 0 CHECK (noindex IN (0, 1)),
  view_count        BIGINT       NOT NULL DEFAULT 0,
  published_at      TIMESTAMP,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (article_type, slug)
);
CREATE INDEX idx_articles_status ON articles (article_type, status, published_at);

CREATE TABLE terms (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  taxonomy          VARCHAR(16)  NOT NULL CHECK (taxonomy IN ('category', 'tag')),
  slug              VARCHAR(191) NOT NULL,
  name              VARCHAR(160) NOT NULL,
  UNIQUE (taxonomy, slug)
);

CREATE TABLE article_terms (
  article_id        CHAR(36)     NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  term_id           CHAR(36)     NOT NULL REFERENCES terms (id) ON DELETE CASCADE,
  PRIMARY KEY (article_id, term_id)
);

CREATE TABLE announcement_targets (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  article_id        CHAR(36)     NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  audience          VARCHAR(16)  NOT NULL CHECK (audience IN ('all', 'alumni', 'members', 'cohort', 'major', 'chapter')),
  cohort_year       SMALLINT,
  major             VARCHAR(120),
  chapter           VARCHAR(120)
);

CREATE TABLE newsletters (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  subject           VARCHAR(255) NOT NULL,
  segment_query     TEXT         NOT NULL,
  body              TEXT         NOT NULL,
  status            VARCHAR(16)  NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'sending', 'sent')),
  scheduled_at      TIMESTAMP,
  sent_at           TIMESTAMP,
  recipient_count   INTEGER      NOT NULL DEFAULT 0
);

-- ───────────────────────────── Agenda, events, tickets ─────────────────────────────

CREATE TABLE agendas (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  title             VARCHAR(255) NOT NULL,
  kind              VARCHAR(16)  NOT NULL CHECK (kind IN ('academic', 'institutional', 'organizational')),
  starts_at         TIMESTAMP    NOT NULL,
  ends_at           TIMESTAMP    NOT NULL,
  location          VARCHAR(255),
  visibility        VARCHAR(16)  NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'alumni', 'members')),
  rrule             VARCHAR(255),
  CHECK (ends_at >= starts_at)
);
CREATE INDEX idx_agendas_start ON agendas (starts_at);

CREATE TABLE events (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  slug              VARCHAR(191) NOT NULL UNIQUE,
  title             VARCHAR(255) NOT NULL,
  summary           TEXT,
  starts_at         TIMESTAMP    NOT NULL,
  ends_at           TIMESTAMP,
  venue             VARCHAR(255),
  address           VARCHAR(500),
  latitude          DECIMAL(9, 6),
  longitude         DECIMAL(9, 6),
  audience          VARCHAR(16)  NOT NULL DEFAULT 'public' CHECK (audience IN ('public', 'alumni')),
  capacity          INTEGER      NOT NULL CHECK (capacity >= 0),
  status            VARCHAR(16)  NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed')),
  cover_media_id    CHAR(36)     REFERENCES media (id) ON DELETE SET NULL,
  auto_certificate  SMALLINT     NOT NULL DEFAULT 0 CHECK (auto_certificate IN (0, 1)),
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE ticket_tiers (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  event_id          CHAR(36)     NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  name              VARCHAR(80)  NOT NULL,
  price             BIGINT       NOT NULL DEFAULT 0 CHECK (price >= 0),
  quantity          INTEGER,
  UNIQUE (event_id, name)
);

CREATE TABLE tickets (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  code              VARCHAR(32)  NOT NULL UNIQUE,
  event_id          CHAR(36)     NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  tier_id           CHAR(36)     REFERENCES ticket_tiers (id) ON DELETE SET NULL,
  user_id           CHAR(36)     REFERENCES users (id),
  member_id         CHAR(36)     REFERENCES members (id),
  order_item_id     CHAR(36),
  hmac_signature    CHAR(64)     NOT NULL,
  status            VARCHAR(16)  NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'checked_in', 'revoked')),
  issued_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  checked_in_at     TIMESTAMP,
  checked_in_by     CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  CHECK ((user_id IS NULL AND member_id IS NOT NULL) OR (user_id IS NOT NULL AND member_id IS NULL))
);
CREATE INDEX idx_tickets_event ON tickets (event_id, status);

CREATE TABLE certificate_templates (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  name              VARCHAR(120) NOT NULL,
  background_media_id CHAR(36)   REFERENCES media (id) ON DELETE SET NULL,
  layout            TEXT         NOT NULL
);

CREATE TABLE certificates (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  cert_number       VARCHAR(40)  NOT NULL UNIQUE,
  template_id       CHAR(36)     NOT NULL REFERENCES certificate_templates (id),
  event_id          CHAR(36)     REFERENCES events (id) ON DELETE SET NULL,
  ticket_id         CHAR(36)     REFERENCES tickets (id) ON DELETE SET NULL,
  participant_name  VARCHAR(160) NOT NULL,
  user_id           CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  member_id         CHAR(36)     REFERENCES members (id) ON DELETE SET NULL,
  file_media_id     CHAR(36)     REFERENCES media (id) ON DELETE SET NULL,
  issued_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at        TIMESTAMP
);

-- ───────────────────────────── Support ─────────────────────────────

CREATE TABLE support_categories (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  name              VARCHAR(120) NOT NULL UNIQUE,
  sla_hours         INTEGER      NOT NULL CHECK (sla_hours > 0)
);

CREATE TABLE support_category_agents (
  category_id       CHAR(36)     NOT NULL REFERENCES support_categories (id) ON DELETE CASCADE,
  user_id           CHAR(36)     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  last_assigned_at  TIMESTAMP,
  PRIMARY KEY (category_id, user_id)
);

CREATE TABLE products (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  sku               VARCHAR(64)  NOT NULL UNIQUE,
  name              VARCHAR(255) NOT NULL,
  kind              VARCHAR(16)  NOT NULL CHECK (kind IN ('merchandise', 'paid_ticket', 'membership', 'donation')),
  price             BIGINT       NOT NULL CHECK (price >= 0),
  stock             INTEGER      CHECK (stock IS NULL OR stock >= 0),
  ticket_tier_id    CHAR(36)     REFERENCES ticket_tiers (id) ON DELETE SET NULL,
  status            VARCHAR(16)  NOT NULL DEFAULT 'draft' CHECK (status IN ('active', 'draft', 'archived')),
  image_media_id    CHAR(36)     REFERENCES media (id) ON DELETE SET NULL
);

CREATE TABLE orders (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  order_number      VARCHAR(32)  NOT NULL UNIQUE,
  user_id           CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  member_id         CHAR(36)     REFERENCES members (id) ON DELETE SET NULL,
  status            VARCHAR(20)  NOT NULL DEFAULT 'awaiting_payment'
                    CHECK (status IN ('awaiting_payment', 'paid', 'fulfilled', 'cancelled', 'refunded')),
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE order_items (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  order_id          CHAR(36)     NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id        CHAR(36)     NOT NULL REFERENCES products (id),
  quantity          INTEGER      NOT NULL CHECK (quantity > 0),
  unit_price        BIGINT       NOT NULL CHECK (unit_price >= 0)
);

CREATE TABLE invoice_sequences (
  period            CHAR(7)      NOT NULL PRIMARY KEY,
  last_number       INTEGER      NOT NULL DEFAULT 0
);

CREATE TABLE invoices (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  invoice_number    VARCHAR(32)  NOT NULL UNIQUE,
  order_id          CHAR(36)     REFERENCES orders (id) ON DELETE SET NULL,
  customer_name     VARCHAR(160) NOT NULL,
  customer_email    VARCHAR(254) NOT NULL,
  status            VARCHAR(16)  NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'paid', 'void', 'overdue')),
  discount          BIGINT       NOT NULL DEFAULT 0 CHECK (discount >= 0),
  tax_rate_bp       INTEGER      NOT NULL DEFAULT 0 CHECK (tax_rate_bp >= 0),
  issued_at         TIMESTAMP,
  due_at            TIMESTAMP
);

CREATE TABLE invoice_lines (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  invoice_id        CHAR(36)     NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  product_id        CHAR(36)     REFERENCES products (id) ON DELETE SET NULL,
  description       VARCHAR(255) NOT NULL,
  quantity          INTEGER      NOT NULL CHECK (quantity > 0),
  unit_price        BIGINT       NOT NULL CHECK (unit_price >= 0)
);

CREATE TABLE payments (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  invoice_id        CHAR(36)     NOT NULL REFERENCES invoices (id),
  method            VARCHAR(32)  NOT NULL,
  amount            BIGINT       NOT NULL CHECK (amount > 0),
  gateway_reference VARCHAR(128) UNIQUE,
  paid_at           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE support_tickets (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  ticket_number     VARCHAR(16)  NOT NULL UNIQUE,
  subject           VARCHAR(255) NOT NULL,
  category_id       CHAR(36)     NOT NULL REFERENCES support_categories (id),
  priority          VARCHAR(8)   NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status            VARCHAR(16)  NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'on_hold', 'resolved', 'closed')),
  requester_user_id CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  requester_member_id CHAR(36)   REFERENCES members (id) ON DELETE SET NULL,
  assignee_id       CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  event_id          CHAR(36)     REFERENCES events (id) ON DELETE SET NULL,
  invoice_id        CHAR(36)     REFERENCES invoices (id) ON DELETE SET NULL,
  product_id        CHAR(36)     REFERENCES products (id) ON DELETE SET NULL,
  sla_due_at        TIMESTAMP    NOT NULL,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_support_queue ON support_tickets (status, category_id, sla_due_at);

CREATE TABLE support_messages (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  ticket_id         CHAR(36)     NOT NULL REFERENCES support_tickets (id) ON DELETE CASCADE,
  author_user_id    CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  author_member_id  CHAR(36)     REFERENCES members (id) ON DELETE SET NULL,
  body              TEXT         NOT NULL,
  is_internal       SMALLINT     NOT NULL DEFAULT 0 CHECK (is_internal IN (0, 1)),
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE support_message_attachments (
  message_id        CHAR(36)     NOT NULL REFERENCES support_messages (id) ON DELETE CASCADE,
  media_id          CHAR(36)     NOT NULL REFERENCES media (id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, media_id)
);

-- ───────────────────────────── Community & giving ─────────────────────────────

CREATE TABLE forum_categories (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  name              VARCHAR(120) NOT NULL UNIQUE,
  position          INTEGER      NOT NULL DEFAULT 0
);

CREATE TABLE forum_threads (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  category_id       CHAR(36)     NOT NULL REFERENCES forum_categories (id) ON DELETE CASCADE,
  author_id         CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  title             VARCHAR(255) NOT NULL,
  is_pinned         SMALLINT     NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
  is_locked         SMALLINT     NOT NULL DEFAULT 0 CHECK (is_locked IN (0, 1)),
  last_activity_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE forum_posts (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  thread_id         CHAR(36)     NOT NULL REFERENCES forum_threads (id) ON DELETE CASCADE,
  author_id         CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  body              TEXT         NOT NULL,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE jobs (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  title             VARCHAR(255) NOT NULL,
  company           VARCHAR(160) NOT NULL,
  location          VARCHAR(160),
  employment_type   VARCHAR(16)  NOT NULL CHECK (employment_type IN ('full_time', 'part_time', 'contract', 'internship')),
  referrer_id       CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  status            VARCHAR(8)   NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  posted_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE mentor_profiles (
  user_id           CHAR(36)     NOT NULL PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  expertise         TEXT         NOT NULL,
  capacity          INTEGER      NOT NULL DEFAULT 3 CHECK (capacity >= 0)
);

CREATE TABLE mentorships (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  mentor_id         CHAR(36)     NOT NULL REFERENCES mentor_profiles (user_id),
  mentee_id         CHAR(36)     NOT NULL REFERENCES users (id),
  status            VARCHAR(16)  NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'active', 'completed', 'declined')),
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (mentor_id, mentee_id),
  CHECK (mentor_id <> mentee_id)
);

CREATE TABLE businesses (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  owner_id          CHAR(36)     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name              VARCHAR(160) NOT NULL,
  category          VARCHAR(80),
  city              VARCHAR(120)
);

CREATE TABLE campaigns (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  title             VARCHAR(255) NOT NULL,
  goal_amount       BIGINT       NOT NULL CHECK (goal_amount > 0),
  status            VARCHAR(16)  NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'completed', 'cancelled')),
  ends_at           TIMESTAMP
);

CREATE TABLE donations (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  campaign_id       CHAR(36)     NOT NULL REFERENCES campaigns (id),
  user_id           CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  member_id         CHAR(36)     REFERENCES members (id) ON DELETE SET NULL,
  donor_display     VARCHAR(160) NOT NULL,
  amount            BIGINT       NOT NULL CHECK (amount > 0),
  receipt_number    VARCHAR(32)  NOT NULL UNIQUE,
  payment_id        CHAR(36)     REFERENCES payments (id) ON DELETE SET NULL,
  donated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ───────────────────────────── OAuth 2.0 & MCP ─────────────────────────────

CREATE TABLE oauth_clients (
  id                VARCHAR(64)  NOT NULL PRIMARY KEY,
  name              VARCHAR(160) NOT NULL,
  client_type       VARCHAR(16)  NOT NULL CHECK (client_type IN ('public', 'confidential')),
  secret_hash       VARCHAR(255),
  redirect_uris     TEXT         NOT NULL,
  grant_types       VARCHAR(255) NOT NULL,
  scopes            VARCHAR(500) NOT NULL,
  is_trusted        SMALLINT     NOT NULL DEFAULT 0 CHECK (is_trusted IN (0, 1)),
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (client_type = 'public' OR secret_hash IS NOT NULL)
);

CREATE TABLE oauth_tokens (
  token_hash        CHAR(64)     NOT NULL PRIMARY KEY,
  token_kind        VARCHAR(16)  NOT NULL CHECK (token_kind IN ('auth_code', 'access', 'refresh')),
  client_id         VARCHAR(64)  NOT NULL REFERENCES oauth_clients (id) ON DELETE CASCADE,
  user_id           CHAR(36)     REFERENCES users (id),
  member_id         CHAR(36)     REFERENCES members (id),
  scopes            VARCHAR(500) NOT NULL,
  code_challenge    VARCHAR(128),
  expires_at        TIMESTAMP    NOT NULL,
  revoked_at        TIMESTAMP,
  CHECK (user_id IS NULL OR member_id IS NULL)
);

CREATE TABLE mcp_declarations (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  kind              VARCHAR(16)  NOT NULL CHECK (kind IN ('tool', 'resource', 'prompt')),
  name              VARCHAR(128) NOT NULL UNIQUE,
  description       TEXT         NOT NULL,
  binding           VARCHAR(16)  NOT NULL CHECK (binding IN ('rpc', 'sql', 'webhook')),
  binding_target    TEXT         NOT NULL,
  input_schema      TEXT,
  required_grant    VARCHAR(96),
  is_enabled        SMALLINT     NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1))
);

CREATE TABLE mcp_rules (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  name              VARCHAR(96)  NOT NULL UNIQUE,
  match_expression  VARCHAR(500) NOT NULL,
  effect            VARCHAR(20)  NOT NULL
                    CHECK (effect IN ('allow', 'deny', 'mask', 'rate_limit', 'require_approval', 'require_grant')),
  config            TEXT,
  priority          INTEGER      NOT NULL DEFAULT 100,
  is_enabled        SMALLINT     NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1))
);

CREATE TABLE mcp_approvals (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  declaration_id    CHAR(36)     NOT NULL REFERENCES mcp_declarations (id) ON DELETE CASCADE,
  client_id         VARCHAR(64)  NOT NULL REFERENCES oauth_clients (id) ON DELETE CASCADE,
  arguments         TEXT         NOT NULL,
  status            VARCHAR(16)  NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'expired')),
  decided_by        CHAR(36)     REFERENCES users (id) ON DELETE SET NULL,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_at        TIMESTAMP
);

-- ───────────────────────────── Integrations ─────────────────────────────

CREATE TABLE geoip_sources (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  name              VARCHAR(120) NOT NULL,
  mode              VARCHAR(16)  NOT NULL CHECK (mode IN ('api', 'direct_url')),
  download_url      VARCHAR(500) NOT NULL,
  credentials_encrypted TEXT,
  schedule          VARCHAR(16)  NOT NULL DEFAULT 'weekly' CHECK (schedule IN ('daily', 'weekly', 'monthly', 'manual')),
  last_sha256       CHAR(64),
  last_updated_at   TIMESTAMP
);

CREATE TABLE geocoding_providers (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  preset            VARCHAR(24)  NOT NULL CHECK (preset IN ('nominatim_public', 'nominatim_self', 'google', 'mapbox', 'custom')),
  endpoint          VARCHAR(500),
  api_key_encrypted TEXT,
  lat_path          VARCHAR(160),
  lng_path          VARCHAR(160),
  is_active         SMALLINT     NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1))
);

CREATE TABLE email_providers (
  id                CHAR(36)     NOT NULL PRIMARY KEY,
  kind              VARCHAR(16)  NOT NULL CHECK (kind IN ('smtp', 'resend', 'sendgrid', 'brevo', 'ses')),
  config_encrypted  TEXT         NOT NULL,
  is_active         SMALLINT     NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1))
);
