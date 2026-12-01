# AlumniGrad — Entity Relationship Diagram

Source of truth for table definitions: [`migrations/0001_baseline.sql`](../../migrations/0001_baseline.sql) and [`migrations/0002_i18n_timezone.sql`](../../migrations/0002_i18n_timezone.sql) (portable across MySQL/MariaDB, PostgreSQL and SQLite).
`users` (internal staff + verified alumni) and `members` (external accounts) are separate identities; every dual-owner table carries `user_id` **xor** `member_id`. Migration 0002 adds `timezone` (default `Asia/Jakarta`) and `preferred_locale` (default `id`) to both `users` and `members`.

```mermaid
erDiagram
  users ||--o{ user_roles : has
  roles ||--o{ user_roles : assigned
  roles ||--o{ role_grants : grants
  users ||--o| mfa_totp : enrolls
  users ||--o{ auth_identities : links
  members ||--o{ auth_identities : links
  users ||--o{ passkeys : registers
  members ||--o{ passkeys : registers
  users ||--o{ sessions : "scope=users"
  members ||--o{ sessions : "scope=members"
  users ||--o{ password_resets : requests
  members ||--o{ password_resets : requests

  users ||--o{ articles : authors
  media ||--o{ articles : cover
  articles ||--o{ article_terms : tagged
  terms ||--o{ article_terms : labels
  articles ||--o{ announcement_targets : targets
  %% content_translations is polymorphic (entity_type + entity_id), so it has no FK;
  %% articles cover article|page|announcement, agendas cover agenda, events cover event.
  articles ||--o{ content_translations : "translated"
  agendas ||--o{ content_translations : "translated"
  events ||--o{ content_translations : "translated"
  users ||--o{ media : uploads

  events ||--o{ ticket_tiers : offers
  events ||--o{ tickets : issues
  ticket_tiers ||--o{ tickets : priced
  users ||--o{ tickets : holds
  members ||--o{ tickets : holds
  certificate_templates ||--o{ certificates : renders
  events ||--o{ certificates : awards
  tickets ||--o| certificates : earns

  support_categories ||--o{ support_tickets : routes
  support_categories ||--o{ support_category_agents : staffed
  users ||--o{ support_category_agents : agent
  support_tickets ||--o{ support_messages : thread
  support_messages ||--o{ support_message_attachments : attaches
  media ||--o{ support_message_attachments : file
  events ||--o{ support_tickets : about
  invoices ||--o{ support_tickets : about
  products ||--o{ support_tickets : about

  products ||--o{ order_items : sold
  orders ||--o{ order_items : contains
  users ||--o{ orders : places
  members ||--o{ orders : places
  orders ||--o| invoices : billed
  invoices ||--o{ invoice_lines : lines
  invoices ||--o{ payments : settled
  ticket_tiers ||--o| products : "sold as"

  campaigns ||--o{ donations : receives
  payments ||--o| donations : funds
  forum_categories ||--o{ forum_threads : groups
  forum_threads ||--o{ forum_posts : replies
  users ||--o{ jobs : refers
  users ||--o| mentor_profiles : mentors
  mentor_profiles ||--o{ mentorships : guides
  users ||--o{ mentorships : mentee
  users ||--o{ businesses : owns

  oauth_clients ||--o{ oauth_tokens : issues
  users ||--o{ oauth_tokens : authorizes
  members ||--o{ oauth_tokens : authorizes
  mcp_declarations ||--o{ mcp_approvals : gated
  oauth_clients ||--o{ mcp_approvals : requests
  mcp_declarations ||--o{ mcp_execution_logs : runs
  oauth_clients ||--o{ mcp_execution_logs : runs
  users ||--o{ audit_logs : acts
```

Standalone configuration tables: `settings`, `modules`, `themes`, `agendas`, `newsletters`, `invoice_sequences`, `mcp_rules`, `geoip_sources`, `geocoding_providers`, `email_providers`, `translations`, `content_translations`, `system_error_logs`, `http_access_logs`, `analytics_daily` (the last five have no foreign key to another table).

## New in migration 0002 (i18n & timezone)

- `translations` — gettext-style admin overrides, keyed by `(locale, domain, context, source_key)`: `id`, `locale`, `domain` (`core` = system-wide strings from `locales/*.json`, `theme` = theme strings from `themes/<slug>/locales/*.json`), `context`, `source_key`, `default_value`, `value`, `is_override`, `updated_at`. Indexed on `locale` and on `(locale, domain)`. **Every locale is overridable, including `en`**: `default_value` is the shipped text (bundle value, or the source key when no bundle translates it) and never changes except on re-scan; `value` is the text actually rendered; `is_override` is 1 exactly when an admin changed `value` away from `default_value`. Reset per-row sets `value = default_value, is_override = 0`; Reset All does the same per locale (optionally per domain). Status derivation: `overridden` when `is_override = 1`, `untranslated` when not overridden and `value = source_key`, otherwise `translated`.
- `content_translations` — multi-language content for `article` | `page` | `announcement` | `agenda` | `event`: `id`, `entity_type`, `entity_id`, `locale`, `title`, `slug`, `excerpt`, `body_html`, `seo_meta` (JSON), `created_at`, `updated_at`. Unique on `(entity_type, locale, slug)` and on `(entity_type, entity_id, locale)`; indexed on `(entity_type, entity_id)`. Polymorphic — no foreign key to a single table; translations are deleted with their content item.
- `system_error_logs` — structured errors: `id`, `level`, `message`, `stack_trace`, `context` (JSON), `correlation_id`, `created_at`.
- `http_access_logs` — request log: `id`, `method`, `path`, `status_code`, `duration_ms`, `ip`, `user_agent`, `created_at`.
- `mcp_execution_logs` — MCP runs: `id`, `declaration_id` → `mcp_declarations`, `client_id` → `oauth_clients`, `status`, `duration_ms`, `error_message`, `created_at`.
- `analytics_daily` — privacy-friendly daily aggregates: `id`, `date`, `metric`, `value`, `updated_at`; unique on `(date, metric)`.
- `users.timezone` / `users.preferred_locale` and `members.timezone` / `members.preferred_locale` — personal overrides of the institutional `default_timezone` / `default_locale` settings (hierarchical fallback: user → member → setting → `Asia/Jakarta` / `id`).

## Key invariants

| Invariant                            | Enforcement                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| Session scope never mixes identities | `sessions` CHECK: `scope='users'` ⇒ `user_id` only; `scope='members'` ⇒ `member_id` only  |
| Members are always external          | `members.member_type` CHECK `= 'external'`                                                |
| Gapless invoice numbers per month    | `invoice_sequences(period)` row-locked increment → `INV/YYYY/MM/NNNNN`                    |
| Ticket authenticity                  | `tickets.hmac_signature` = HMAC-SHA256(server key, `code                                  | event_id | holder`) |
| Media integrity                      | `media.sha256` + `byte_size` verified after chunk assembly                                |
| Translation override uniqueness      | `translations` UNIQUE `(locale, domain, context, source_key)`                             |
| Default vs override                  | `translations.default_value` (shipped) vs `value` (rendered); `is_override = 1` iff an admin changed the value, for every locale including `en` |
| Reset semantics                      | Per-row / per-locale(+domain) reset sets `value = default_value, is_override = 0`         |
| One translation per entity + locale  | `content_translations` UNIQUE `(entity_type, entity_id, locale)`; slug UNIQUE per `(entity_type, locale)` |
| One aggregate per day + metric       | `analytics_daily` UNIQUE `(date, metric)`                                                 |
| Timezone / locale fallback           | Personal `timezone`/`preferred_locale` → `default_timezone`/`default_locale` → `Asia/Jakarta`/`id` |
| Read-only MCP SQL                    | `mcp_declarations.binding='sql'` executed on a read-only connection with bound parameters |
| Secrets at rest                      | `*_encrypted` columns hold AES-GCM envelopes; hashes (`*_hash`) are never reversible      |
