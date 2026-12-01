# AlumniGrad

A Bun-native starting point for an alumni community. This repository currently contains a small SSR application and foundation, **not a production-ready implementation of the complete platform**.

## Run

Install Bun, then run:

```sh
bun install
cp .env.example .env
bun run build
bun run dev
```

Visit `http://localhost:3000`. Bun loads `.env` automatically. `bun run start` runs without hot reload. Set `SITE_URL` to the public HTTP(S) origin for canonical URLs, and set `SOCKET_PATH` to use a Unix socket instead of TCP. The sample Nginx configuration serves the built assets directly and proxies to the socket; restrict socket access to the application and Nginx users and terminate TLS in production.

`bun run typecheck` and `bun test` verify the starter. Rebuild after client changes. A fresh cryptographically random build ID is generated for each build and scopes the client BroadcastChannel.

## Current functionality

SQLite is initialized from `migrations/001_initial.sql` at startup. The `modules` table controls visibility of the forum and event routes, and `content` holds plain-text published articles, pages, and events. Unpublished content and disabled module routes return 404. The forum route is a placeholder, not a forum implementation. The read-only `modules.list` JSON-RPC method exposes module state. Password hashing helpers use Argon2id with a 20 MiB default and an 8 MiB minimum, but are not wired to an account system. Bun's password API does not expose parallelism and currently produces hashes with parallelism 1 rather than the requested default of 2. React renders public pages on the server and hydrates them in the browser; content and SEO metadata are escaped.

## Not yet implemented

MySQL/MariaDB and PostgreSQL adapters and portable migrations; user accounts, roles, permissions, sessions, Google OAuth, passkeys, and the OAuth server; MCP; CMS editing, announcements and builders; AI, forum, ticketing, QR check-in, and certificates. Cross-tab state synchronization is present, but RPC deduplication is not. Do not deploy this starter as an authenticated or feature-complete platform.
