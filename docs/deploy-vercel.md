# Deploying AlumniGrad on Vercel

AlumniGrad runs on Vercel through the **Bun runtime** (public beta) using
Vercel's Bun framework preset: `vercel.json` sets `bunVersion: "1.x"` and
the root `server.ts` calls `Bun.serve()` once at module load with the same
`fetch` handler the local `bun src/server/main.ts serve` flow uses. No
routing, RPC, auth or rendering logic is duplicated for Vercel — the local
Bun flow stays the primary target and is untouched.

> Status: the Vercel path is wired, typechecked and smoke-tested locally
> (see [Verification](#verification)). **No production deploy to Vercel
> has been performed from this repository** — the first deploy must be
> done by an operator with a Vercel account, and the checklist below is
> the procedure for it.

## Prerequisites

- A Vercel account and this repository connected to a Vercel project
  (or the Vercel CLI: `bunx vercel login` then `bunx vercel deploy`).
- A PostgreSQL database reachable from Vercel: **Vercel Postgres**,
  Neon or **Supabase (recommended — see [Supabase](#supabase))**.
  SQLite is **not** supported on Vercel — the
  function filesystem is ephemeral and a SQLite file would silently lose
  every write. The entrypoint refuses to boot with SQLite on Vercel
  (`assertVercelDatabase` in `src/server/vercel.ts`) instead of losing
  data quietly.
- `bun.lock` committed (present) — the Bun framework preset requires the
  text lockfile; the legacy binary `bun.lockb` is not detected.
- Node 20+ / Bun 1.2+ locally for the verification steps below.

## Environment variables

Set these in the Vercel project (Settings → Environment Variables) before
the first deploy:

| Variable | Required | Value |
| --- | --- | --- |
| `DATABASE_URL` | yes * | `postgres://user:password@host:5432/dbname` (Supabase, Vercel Postgres or Neon; must accept connections from Vercel, TLS as the provider requires) |
| `APP_SECRET` | yes | Random secret, at least 32 characters. Signs ticket QR HMACs and signed attachment URLs — keep it stable across deploys or previously issued QR codes / signed URLs stop verifying. |
| `NODE_ENV` | yes | `production` (Vercel sets this for the build; set it for the Function runtime too) |
| `TRUST_PROXY` | yes | `1` — Vercel terminates TLS and forwards `X-Forwarded-For`; without it, rate limiting and audit IPs see the proxy address. |

\* `DATABASE_URL` is **not needed when the Vercel Supabase integration is
installed** — see [Supabase integration](#supabase-integration-recommended)
below. The app then reads the integration's
`POSTGRES_URL_NON_POOLING` (direct, preferred) or `POSTGRES_URL`
(pooled). A manually set `DATABASE_URL` still overrides both.

No other variable is needed. `LISTEN` is ignored on Vercel (the platform
owns the endpoint); `THEMES_DIR` defaults to the bundled `themes/`
directory; `BUILD_ID` defaults to a hash of the package version.

## Deploy steps

1. Set the environment variables above.
2. Deploy: push to `main` (if the repo is connected) or `bunx vercel deploy`.
   Vercel runs `bun install --frozen-lockfile`, then the build command
   `bun run build` (`bun src/client/build.ts`), which produces the
   panel/portal client in `dist/client`. If that build step ever fails to
   produce the bundle, the server builds it once at boot instead (see
   `ensureClientBundle` in `src/server/vercel.ts`) — the deploy still
   works, with a slower first cold start.
3. On first boot the function applies migrations `0001`–`0004` and seeds
   (roles, modules, default settings, core id/en translations) against
   `DATABASE_URL`, exactly like a local `bun src/server/main.ts serve`.
4. **No `site_url` setup is needed.** With no `site_url` configured the
   site is global: it serves on the deployment domain
   (`<your-app>.vercel.app`, a custom domain, anything) with no redirect
   and no canonical-host enforcement. Only set `site_url` in the panel if
   you want to pin the site to one canonical domain — changing it shows
   the security-risk confirmation modal. See
   [Site URL](#site-url-automatic-global-by-default).
5. Create the first superadmin. There is no `user:create` CLI on Vercel;
   run it locally against the same database:

   ```sh
   DATABASE_URL='postgres://…' APP_SECRET='<same-secret>' \
     bun src/server/main.ts user:create \
     --email admin@example.org --username admin --name "Admin" --role superadmin
   ```

   (`ADMIN_PASSWORD` env or an interactive prompt supplies the password.)

### Runtime asset files (`includeFiles`)

Vercel only deploys files the code statically imports. The server reads
three directories from disk at runtime, so `vercel.json` declares them in
`functions["server.ts"].includeFiles` (per
[Vercel's `functions` reference](https://vercel.com/docs/projects/project-configuration/vercel-json#functions)):

- `migrations/**` — SQL migrations applied at boot (`src/server/db/migrate.ts`)
- `themes/**` — `theme.json`, `.hbs` templates, partials, theme locales and theme assets
- `locales/**` — core `en.json` / `id.json` translation bundles

Without this, the first deploy booted to a 503
`{"error":"Service temporarily unavailable"}` with `vercel init failed:
ENOENT: scandir '/var/task/migrations'` in the Function Logs. `dist/client`
needs no entry — it is produced by the build command. `storage/` (uploads,
attachments) is deliberately **not** included: it is runtime state that
does not persist on Vercel (see [Limitations](#limitations--what-does-not-fully-work-on-vercel)).

### Site URL (automatic, global by default)

With no `site_url` configured the site is **global**: it serves on whatever
domain a request arrives on — the Vercel deployment domain, a custom
domain, localhost — with no redirect and no canonical-host enforcement.
Canonical links, `og:url`, the RPC/stream origin checks, cookie `Secure`
and WebAuthn origin/`rpId` all derive from the request's own origin
(`x-forwarded-proto` is honoured when `TRUST_PROXY=1`).

Only set `site_url` (panel → Settings) if you want to pin the site to one
canonical domain: with `host_mode: force_redirect` every other host is
then 308-redirected to it, exactly as before. Changing `site_url` is a
high-risk change and shows the security-risk confirmation modal. Setting
`site_url` back to empty returns the site to global mode. There is no
seed default to fix up and no SQL step — a fresh deploy works on its
domain out of the box.

## Supabase integration (recommended)

Instead of setting `DATABASE_URL` by hand, install the official
**Supabase integration** from the Vercel Marketplace (Vercel dashboard →
your project → Integrations → Supabase) and connect it to your Supabase
project. It auto-installs these environment variables into the Vercel
project:

- `POSTGRES_URL`, `POSTGRES_PRISMA_URL`, `POSTGRES_URL_NON_POOLING`,
  `POSTGRES_USER`, `POSTGRES_HOST`, `POSTGRES_PASSWORD`,
  `POSTGRES_DATABASE`
- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`
  (plus the `NEXT_PUBLIC_SUPABASE_*` copies)

**No manual `DATABASE_URL` is needed after that.** The app resolves its
database URL in this order (`resolveDatabaseUrl` in
`src/server/config.ts`):

1. `DATABASE_URL` — explicit, always wins (set it only if you want to
   override the integration).
2. `POSTGRES_URL_NON_POOLING` — the integration's direct connection
   (port `5432`, no PgBouncer). Preferred: it works identically for
   migrations and for runtime with `Bun.SQL`.
3. `POSTGRES_URL` — the integration's pooled connection. Works for
   runtime and migrations alike (see the Supabase section below).
4. Local default `sqlite://storage/alumnigrad.db` — which the Vercel
   guard (`assertVercelDatabase`) refuses, so a deployment with none of
   the variables set fails fast with a message naming the missing
   variables instead of booting on ephemeral SQLite.

`POSTGRES_PRISMA_URL` is deliberately **not** read: it is the
Prisma-oriented form of the pooled URL and there is no reason to prefer
it over `POSTGRES_URL`.

For migrations, run them locally against the **direct** URL — the value
of `POSTGRES_URL_NON_POOLING` from the Vercel project settings (or the
Supabase dashboard's direct connection string). The transaction pooler
URL works too (see below); the direct URL is just faster:

```sh
DATABASE_URL='<value of POSTGRES_URL_NON_POOLING>' \
  bun src/server/main.ts migrate
```

The `SUPABASE_*` keys are **not used by the app** — only the
`POSTGRES_*` connection variables are. Only Supabase Postgres is used;
Supabase Auth, Storage and Realtime are not (see the scope note under
[Supabase](#supabase) below).

## Database import

### Supabase

Supabase works as the Postgres database for this deployment — it **is**
Postgres, and the app already detects a `postgres://` `DATABASE_URL`
(`dialectOf` in `src/server/db/index.ts`) and talks to it with `Bun.SQL`.
It is the recommended option when you do not want to manage a database
server. If you are not using the
[Supabase integration](#supabase-integration-recommended) above, create a
Supabase project, then set `DATABASE_URL` to its
connection string (Project Settings → Database → Connection string, URI
format, e.g. `postgres://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`).

Any Supabase connection string works for both the app and migrations,
including the transaction-mode pooler (port `6543`): `openDatabase`
(`src/server/db/index.ts`) opens PostgreSQL with `prepare: false`, so no
named prepared statement is ever created and the transaction pooler's
reused server connections cannot collide with one (`prepared statement …
already exists` used to kill boot on exactly that URL). The direct
connection or the session-mode pooler (port `5432`) is still preferred
when you have the choice — without named statements every query is
parsed and planned again on each run — but it is no longer required.

```sh
DATABASE_URL='postgres://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres' \
  bun src/server/main.ts migrate
```

Note the precedence: a manually set `DATABASE_URL` wins over the
integration's `POSTGRES_URL_NON_POOLING` (see `resolveDatabaseUrl` in
`src/server/config.ts`). If you paste the transaction pooler URL
(port `6543`) as `DATABASE_URL` yourself, that is the URL the app uses —
it works, via `prepare: false` above, but the integration's direct URL
is the faster one.

Scope note, stated honestly: **only Supabase Postgres is used.** The
app does not use Supabase Auth (logins stay in the app's own
`users`/`members` tables with Argon2id + sessions), Supabase Storage
(uploads stay on local disk / are unsupported on Vercel, see
[Limitations](#limitations)) or Supabase Realtime (forum live updates
use the app's own SSE hub). Supabase is a managed Postgres host here,
nothing more.

### Schema — migrations 0001–0004

The schema always comes from the SQL migrations in `migrations/`
(`0001_baseline.sql` … `0004_passkey_attestation.sql`). They run
automatically on first boot (see step 3 above), or explicitly before
deploying:

```sh
DATABASE_URL='postgres://…' bun src/server/main.ts migrate
```

Never create tables by hand or import a schema dump that bypasses the
migrations — later migrations assume the `schema_migrations` ledger is
accurate, and a hand-built schema will diverge from it.

### Seed data

Seeding is part of the same boot path (`seed()` in
`src/server/db/seed.ts`): system roles + grants, one row per module, the
default locale/timezone settings on a fresh install, and the core id/en
translations. Seeding is idempotent — it only fills empty tables and
never overwrites admin edits — so re-running it on an existing database
is safe.

### Importing existing data

There is **no built-in database import tool** in this repository
(no `db:import` command, no admin import UI).

- **PostgreSQL → PostgreSQL** (the supported path): dump the source
  database with `pg_dump` and restore it into the Vercel Postgres
  database with `pg_restore`/`psql`, then run `bun src/server/main.ts
  migrate` so the `schema_migrations` ledger and any newer migrations
  are applied on top:

  ```sh
  pg_dump -Fc -d "$SOURCE_DATABASE_URL" -f alumnigrad.dump
  pg_restore -d "$DATABASE_URL" alumnigrad.dump
  DATABASE_URL="$DATABASE_URL" bun src/server/main.ts migrate
  ```

  Restore into an **empty** database (the dump contains the tables);
  do not restore over a database the app has already migrated and
  seeded, or the seed rows and the dump will conflict. Verify
  afterwards with `SELECT * FROM schema_migrations;` (it must list
  `0001`–`0004`) and a `system.ping` against the deployment.

- **SQLite → PostgreSQL** (current local database → Vercel): there is
  **no direct dump/restore** — `pg_dump`/`pg_restore` cannot read a
  SQLite file, and this repository ships no SQLite-to-Postgres
  converter. Importing a SQLite database is a **manual step / known
  gap**: the data must be converted table by table (schema first via
  the migrations above, then rows exported from SQLite and loaded into
  Postgres with matching UUIDs, timestamps in UTC and foreign keys
  intact). Do not invent a converter here; if this migration is needed,
  it is a separate task with its own verification (row counts per table
  + a full `bun test` against the imported Postgres database).

- **Media files are not in the database.** `storage/uploads/` (local
  disk) does not transfer with a database dump. Uploaded files must be
  copied separately — and on Vercel they cannot live on local disk at
  all (see [Limitations](#limitations)).

## Verification

After a deploy, check from outside the deployment:

```sh
curl -s https://<your-app>.vercel.app/healthz
# {"ok":true,"build":"0.1.0-<hash>"}

curl -s -X POST https://<your-app>.vercel.app/api/rpc \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"system.ping","params":{}}'
# {"jsonrpc":"2.0","id":1,"result":{"pong":true}}
```

Then open `/` (public site), `/portal` (member portal) and
`/dashboard` (panel login) in a browser and confirm the client bundle
loads (no 404 on `/client/main.js`).

## Limitations — what does not (fully) work on Vercel

- **Ephemeral filesystem.** Anything written under `storage/` is lost
  when the function instance is recycled: chunked uploads, generated
  certificate PDFs, GeoIP `.mmdb` downloads and the `storage/geoip`
  database do not persist. Uploads appear to succeed and then vanish.
  Durable storage needs an external object store — not implemented in
  this task; treat media on Vercel as unsupported until that exists.
- **Single-process in-memory state, times N instances.** The forum SSE
  hub (`/api/forum/stream`), the in-memory rate limiter and the
  settings cache live per instance. SSE subscribers only receive events
  published on their own instance, and rate limits are enforced
  per-instance, not globally. A multi-instance deployment needs an
  external broker/store for these; the local single-process server does
  not.
- **Long-lived work.** Vercel Functions have a maximum duration
  (`maxDuration: 60` in `vercel.json`, the Hobby-plan ceiling; raise it
  on Pro). Long uploads, newsletter fan-out and the hourly
  expired-session sweep have no background worker on Vercel — the
  sweep is skipped entirely (sessions still expire lazily on lookup:
  `findSession` only accepts `expires_at > now`). Newsletter sending
  is sequential per recipient and can exceed the limit on large lists.
- **Sharp (article image optimization).** `sharp` is dynamically
  imported only when an article image is optimized, so a missing native
  binary cannot crash boot — but whether its native binary loads on the
  Vercel Bun runtime is **untested**. If it fails, that upload's
  completion fails (the original file is stored first; only the WebP
  variants fail). Non-article uploads are unaffected.
- **GeoIP.** No `.mmdb` ships with the deployment and downloads do not
  persist (see above). `provider.geoipLookup` returns no result until
  an operator downloads a database into `storage/geoip` — and it will
  be gone at the next recycle.
- **Bun runtime is public beta.** Automatic source maps, bytecode
  caching and `node:http`/`node:https` request metrics are not
  supported on it (request metrics for `fetch` are). Vercel manages
  the Bun patch version from `bunVersion: "1.x"`; local Bun is 1.4.4.
- **Cold starts.** The first request to an instance waits for
  migrate + seed (+ a client build if `dist/client` is missing).
  Keep the database warm or accept the first-request latency.
- **PostgreSQL only.** MySQL is supported by the codebase locally but
  was not configured or tested for this Vercel target; the Vercel
  guard only enforces "not SQLite".

## Local verification (no Vercel account needed)

```sh
bun run typecheck && bun run lint && bun test
TZ=Asia/Jakarta bun test --test-name-pattern "formats long and short tokens"
TZ=UTC bun test --test-name-pattern "formats long and short tokens"
bun server.ts   # serves the app exactly as Vercel does, on LISTEN (default 3000)
```

`tests/server/vercel.test.ts` covers the SQLite guard, the database URL
resolution from the Vercel Supabase integration variables
(`DATABASE_URL` → `POSTGRES_URL_NON_POOLING` → `POSTGRES_URL` → local
SQLite default), the `vercel.json` shape, and a live subprocess smoke
test of `server.ts` (`/healthz` 200,
`/` 200 on the request host with no redirect, and the guard refusing SQLite
under `VERCEL=1`). A real `vercel deploy` was **not** run here (no
Vercel account / login in this environment) — that remains the operator
step in [Deploy steps](#deploy-steps).
