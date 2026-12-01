# AlumniGrad
Alumni Grad - System To Connect Alumni & Educational Institution

> **Status: Phase 1 — server foundation.** The Phase 0 mockup and data design are approved; the Bun server now serves the public theme and the JSON-RPC API. The production panel and portal clients are next.

## Phase 0 deliverables

| Deliverable | Location |
| --- | --- |
| Clickable mockup (public theme, `/portal`, `/<panel_slug>`) | `mockup/` — screen index at `#/screens` |
| Public Handlebars theme with fallback hierarchy | `themes/default/` |
| Figma-ready screen & component spec | `docs/figma-spec.md` |
| Mermaid ERD | `docs/database/erd.md` |
| Portable SQL DDL (MySQL/MariaDB, PostgreSQL, SQLite) | `migrations/0001_baseline.sql` |
| Tests (policies, theme hierarchy, invoices, schema on SQLite) | `tests/` |

## Server (Phase 1)

| Area | Location |
| --- | --- |
| Entry point and CLI (`serve`, `migrate`, `user:create`) | `src/server/main.ts` |
| Request pipeline: canonical host, security headers, maintenance, assets | `src/server/app.ts` |
| Database over `Bun.SQL` (SQLite, PostgreSQL, MySQL/MariaDB) and migrations | `src/server/db/`, `migrations/` |
| Argon2id passwords, scoped `users`/`members` sessions, RBAC | `src/server/auth/` |
| JSON-RPC 2.0 at `POST /api/rpc` | `src/server/rpc/` |
| Server-rendered public pages through the theme hierarchy | `src/server/http/` |
| Rules shared by the server and the mockup | `src/shared/` |

Configuration comes from the environment; everything else is a superadmin setting stored in the database.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `sqlite://storage/alumnigrad.db` | `sqlite://…`, `postgres://…` or `mysql://…` |
| `LISTEN` | `3000` | `port`, `host:port` or `unix:/dev/shm/alumnigrad.sock` |
| `APP_SECRET` | dev-only value | HMAC secret, required (≥ 32 chars) in production |
| `TRUST_PROXY` | `0` | Number of trusted reverse proxies (`true` = 1); honors `CF-Connecting-IP` / `X-Forwarded-For` |
| `THEMES_DIR` | `themes/` | Theme root |

```sh
ADMIN_PASSWORD='…' bun run user:create --email admin@example.ac.id --username admin --name "Admin"
bun start             # migrates, seeds roles/modules, then listens
```

Requests whose host differs from the `site_url` setting are redirected there (308) unless host mode is `allow_any`, so set `site_url` (or open `/` via that host) before testing locally.

## Development

Requires [Bun](https://bun.sh) ≥ 1.3.

```sh
bun install
bun run mockup:dev     # build + serve on http://localhost:4173
bun run typecheck
bun run lint
bun test              # PostgreSQL/MySQL suites run when TEST_POSTGRES_URL / TEST_MYSQL_URL are set
```
