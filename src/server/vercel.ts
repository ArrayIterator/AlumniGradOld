/**
 * Vercel deployment helpers for the Bun runtime (`bunVersion: "1.x"`).
 *
 * Vercel's Bun framework preset sends every request to a single `Bun.serve()`
 * server declared in the root `server.ts` entrypoint — the same `fetch`
 * handler the local `bun src/server/main.ts serve` flow uses, so no routing
 * logic is duplicated. This module holds the Vercel-specific pieces of that
 * entrypoint (kept separate so tests can import them without starting a
 * server):
 *
 * - {@link assertVercelDatabase} — fails fast when the deployment would run
 *   on the ephemeral filesystem (SQLite), instead of silently losing data.
 * - {@link initVercelApp} — opens the database, applies migrations, seeds
 *   and returns the shared `fetch` handler.
 * - {@link ensureClientBundle} — builds `dist/client` at boot when the
 *   Vercel build step did not produce it.
 *
 * What stays local-only: the hourly expired-session sweep from `main.ts`
 * (sessions still expire lazily — `findSession` only accepts
 * `expires_at > now` — the sweep is just cleanup) and the `SIGINT`/`SIGTERM`
 * shutdown handlers (a serverless instance has no long-lived process to
 * shut down). See `docs/deploy-vercel.md` for the full limitations list.
 */
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createApp } from "./app";
import { type Config, loadConfig } from "./config";
import { type Db, dialectOf, openDatabase } from "./db";
import { migrate } from "./db/migrate";
import { seed } from "./db/seed";
import { registry } from "./rpc/registry";
import { MemoryRateLimiter } from "./security/rate-limit";
import { SettingsStore } from "./settings-store";

/**
 * Refuses an ephemeral SQLite database on Vercel.
 *
 * A Vercel Function's filesystem is discarded when the instance is recycled,
 * so a SQLite file there would silently lose every write. PostgreSQL is the
 * only supported database on Vercel.
 * @param config - process configuration (its `databaseUrl` is checked).
 * @param env - environment to read the `VERCEL` marker from (defaults to
 *   `process.env`); `VERCEL === "1"` is how Vercel marks its own runtime.
 * @throws when running on Vercel with a SQLite `DATABASE_URL`.
 */
export function assertVercelDatabase(
  config: Config,
  env: Record<string, string | undefined> = process.env,
): void {
  if (env.VERCEL === "1" && dialectOf(config.databaseUrl) === "sqlite") {
    throw new Error(
      "DATABASE_URL must be PostgreSQL on Vercel: a SQLite file lives on the ephemeral " +
        "function filesystem and is lost when the instance is recycled. Set DATABASE_URL to " +
        "Vercel Postgres (or Neon/Supabase), or install the Vercel Supabase integration " +
        "(it provides POSTGRES_URL_NON_POOLING / POSTGRES_URL, which the app reads when " +
        "DATABASE_URL is unset), and redeploy.",
    );
  }
}

/** An initialized application: its database plus the shared `fetch` handler. */
export interface VercelApp {
  /** Open database (PostgreSQL on Vercel, any supported engine locally). */
  db: Db;
  /** The same `fetch` handler `createApp` returns for `Bun.serve`. */
  fetch: (req: Request) => Promise<Response>;
}

/**
 * Opens the database, applies pending migrations and seeds, then builds the
 * request handler. Mirrors the `open()` + `createApp()` steps of
 * `src/server/main.ts`; kept separate because `main.ts` runs its CLI at
 * import time and cannot be imported by the serverless entrypoint.
 * @param config - process configuration; defaults to {@link loadConfig}.
 * @returns the database and the `fetch` handler.
 */
export async function initVercelApp(config: Config = loadConfig()): Promise<VercelApp> {
  if (config.databaseUrl.startsWith("sqlite://")) {
    await mkdir(dirname(config.databaseUrl.slice("sqlite://".length)), { recursive: true });
  }
  const db = await openDatabase(config.databaseUrl);
  const applied = await migrate(db);
  if (applied.length) {
    console.log(`applied migrations: ${applied.join(", ")}`);
  }
  await seed(db);
  const fetch = createApp(
    { db, config, settings: new SettingsStore(db), limiter: new MemoryRateLimiter() },
    registry,
  );
  return { db, fetch };
}

/**
 * Builds the panel/portal client bundle when `dist/client` is missing.
 *
 * Vercel's build step (`bun run build`, see `vercel.json`) normally produces
 * it; this is the safety net for deployments where that step did not run, so
 * `/portal` and the panel do not serve a shell whose `/client/main.js` 404s.
 * The build is skipped entirely when the bundle already exists.
 * @returns `true` when a build ran, `false` when the bundle was already there.
 */
export async function ensureClientBundle(): Promise<boolean> {
  const entry = Bun.file(join(process.cwd(), "dist", "client", "main.js"));
  if (await entry.exists()) {
    console.log("client bundle already exists");
    return false;
  }
  const { buildClient } = await import("../client/build");
  const { buildId, outputs } = await buildClient();
  console.log(`client built at boot (${buildId}): ${outputs} files -> dist/client`);
  return true;
}
