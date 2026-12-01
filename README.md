# AlumniGrad
Alumni Grad - System To Connect Alumni & Educational Institution

> **Status: Phase 1 — completing all phases.** Phase 0 was approved retroactively by the user on 2026-12-01 (Accept All) after deep inspection found i18n/timezone gaps; those blockers are now completed (migration 0002, `timezones.ts`, translations, locale → flag mapping). The Bun server serves the public theme and the JSON-RPC API; the production panel and portal clients (`src/client/`, built to `dist/client/`) are implemented and the client + theme test suite (`tests/client-themes.test.ts`, `tests/integration.test.ts`) passes.

## Phase 0 deliverables

| Deliverable | Location |
| --- | --- |
| Clickable mockup (public theme, `/portal`, `/<panel_slug>`) | `mockup/` — screen index at `#/screens` |
| Public Handlebars theme with fallback hierarchy | `themes/default/` |
| Figma-ready screen & component spec | `docs/figma-spec.md` |
| Mermaid ERD | `docs/database/erd.md` |
| Portable SQL DDL (MySQL/MariaDB, PostgreSQL, SQLite) | `migrations/0001_baseline.sql`, `migrations/0002_i18n_timezone.sql` (i18n, timezone, observability, analytics) |
| IANA timezone catalog & ISO 8601 duration helpers | `src/shared/timezones.ts` |
| Core locale bundles (`id`, `en`) | `locales/` — complete: every `en` key has an `id` counterpart, and every gettext key in `themes/default/` is covered by the core or theme bundle |
| Theme locale bundles (`id`, `en`) | `themes/default/locales/` — complete, same coverage rule |
| Locale → flag mapping (ISO 639-1 → ISO 3166-1 alpha-2 → flag emoji) | `src/shared/i18n.ts` (`localeFlag`, `localeToCountryCode`) — used by the panel Translations UI, the public locale switcher (`{{locale_flag}}`), and the client language switcher |
| Production client (React 19 + Zustand + `BroadcastChannel`, panel + portal) | `src/client/` — `bun src/client/build.ts` → `dist/client` |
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

## Production client (panel + portal)

`src/client/` is the real React 19 client (the mockup under `mockup/` is the
clickable spec). It hydrates the server-rendered shell (`src/client/ssr.tsx`),
calls JSON-RPC 2.0 at `POST /api/rpc` with the `x-csrf-token` header, keeps
state in a Zustand store synced across tabs over a `BroadcastChannel` named
`alumnigrad:<BUILD_ID>`, and localizes with the same `id`/`en` bundles as the
theme (language switcher with flags in the header; panel nav group
**Localization → Translations**, **Timezone & ISO**).

```sh
bun src/client/build.ts   # Bun.build → dist/client (static files for Nginx)
```

The client bundle is never embedded in the server binary. Article images are
resized in-browser (`src/client/lib/image-resizer.ts`, `OffscreenCanvas` +
`createImageBitmap`, WebP output); certificate templates, documents and
attachments bypass resizing.

## Development

Requires [Bun](https://bun.sh) ≥ 1.3.

```sh
bun install
bun run mockup:dev     # build + serve on http://localhost:4173
bun run typecheck      # strict TS (noUncheckedIndexedAccess, exactOptionalPropertyTypes)
bun run lint           # Biome
bun test              # PostgreSQL/MySQL suites run when TEST_POSTGRES_URL / TEST_MYSQL_URL are set
```

Quality gate before any handoff: `bun run typecheck`, `bun run lint`, and
`bun test` must all be green. Tests live in `tests/`; the client + themes +
i18n suite is `tests/client-themes.test.ts` and `tests/integration.test.ts` —
it asserts, among other things, that every `id` translation exists (no
Indonesian page falls back to English because an `id` key is empty) and that
the public theme renders Indonesian when `site.lang` is `id`.
