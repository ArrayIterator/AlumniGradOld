# AlumniGrad — Entity Relationship Diagram

Source of truth for table definitions: [`migrations/0001_baseline.sql`](../../migrations/0001_baseline.sql) (portable across MySQL/MariaDB, PostgreSQL and SQLite).
`users` (internal staff + verified alumni) and `members` (external accounts) are separate identities; every dual-owner table carries `user_id` **xor** `member_id`.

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
  users ||--o{ audit_logs : acts
```

Standalone configuration tables: `settings`, `modules`, `themes`, `agendas`, `newsletters`, `invoice_sequences`, `mcp_rules`, `geoip_sources`, `geocoding_providers`, `email_providers`.

## Key invariants

| Invariant                            | Enforcement                                                                               |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| Session scope never mixes identities | `sessions` CHECK: `scope='users'` ⇒ `user_id` only; `scope='members'` ⇒ `member_id` only  |
| Members are always external          | `members.member_type` CHECK `= 'external'`                                                |
| Gapless invoice numbers per month    | `invoice_sequences(period)` row-locked increment → `INV/YYYY/MM/NNNNN`                    |
| Ticket authenticity                  | `tickets.hmac_signature` = HMAC-SHA256(server key, `code                                  | event_id | holder`) |
| Media integrity                      | `media.sha256` + `byte_size` verified after chunk assembly                                |
| Read-only MCP SQL                    | `mcp_declarations.binding='sql'` executed on a read-only connection with bound parameters |
| Secrets at rest                      | `*_encrypted` columns hold AES-GCM envelopes; hashes (`*_hash`) are never reversible      |
