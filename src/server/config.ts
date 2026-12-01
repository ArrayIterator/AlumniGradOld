/**
 * Process configuration read once from the environment. Everything an administrator can change at
 * runtime lives in the `settings` table instead (see `src/shared/settings.ts`).
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import pkg from "../../package.json";

/** Where the HTTP server listens. */
export type Listen = { kind: "tcp"; hostname: string; port: number } | { kind: "unix"; path: string };

/** Immutable process configuration. */
export interface Config {
  env: "development" | "production" | "test";
  databaseUrl: string;
  listen: Listen;
  /** Secret for HMAC signatures (tickets, signed attachment URLs). At least 32 characters in production. */
  appSecret: string;
  /** Number of trusted reverse proxies in front of the server (0 = ignore proxy headers). */
  trustProxy: number;
  themesDir: string;
  /** `<version>-<hash>` derived deterministically from the version (see {@link stableBuildId}); also names the client `BroadcastChannel`. */
  buildId: string;
}

/**
 * Parses `LISTEN`: `3000`, `127.0.0.1:3000`, or `unix:/dev/shm/alumnigrad.sock`.
 * @throws on malformed values.
 */
export function parseListen(value: string): Listen {
  if (value.startsWith("unix:")) {
    return { kind: "unix", path: value.slice(5) };
  }
  const match = /^(?:(.+):)?(\d{1,5})$/.exec(value);
  const port = Number(match?.[2]);
  if (!match || port < 1 || port > 65535) {
    throw new Error(`Invalid LISTEN value: ${value}`);
  }
  return { kind: "tcp", hostname: match[1] ?? "127.0.0.1", port };
}

/** Secret used only by the test suite (`NODE_ENV=test`) when no `APP_SECRET` is set. */
export const TEST_APP_SECRET = "test-only-secret-change-me-please-000";

/**
 * Derives a build id that is stable across restarts of the same build: the version
 * plus a hash of the version, so it changes exactly when the shipped code changes.
 * A `BUILD_ID` supplied by the environment (CI / `Bun.build` `define`) wins.
 * @returns e.g. `0.1.0-a1b2c3d4e5f6`.
 */
export function stableBuildId(version: string, override?: string): string {
  if (override && override.length > 0) {
    return override;
  }
  return `${version}-${createHash("sha256").update(version).digest("hex").slice(0, 12)}`;
}

/**
 * Resolves the database URL from the environment.
 *
 * Fallback order (first non-empty value wins):
 *
 * 1. `DATABASE_URL` — explicit, always wins. This is the only variable
 *    the app documented before, and it keeps working everywhere.
 * 2. `POSTGRES_URL_NON_POOLING` — the direct connection installed by the
 *    official Vercel Supabase integration (port 5432, no PgBouncer).
 *    A direct connection works for both migrations and runtime with
 *    `Bun.SQL`, with no pooling-mode surprises.
 * 3. `POSTGRES_URL` — the pooled connection installed by the same
 *    integration. Works for runtime and migrations alike: `openDatabase`
 *    opens PostgreSQL with `prepare: false`, so a transaction-mode pooler
 *    (which reuses server connections without `DISCARD ALL`) cannot trip
 *    over named prepared statements. The direct URL above is still the
 *    faster choice when both are available.
 * 4. Local default `sqlite://storage/alumnigrad.db`.
 *
 * `POSTGRES_PRISMA_URL` is deliberately **not** used: it is the
 * Prisma-oriented form of the pooled URL, and there is no reason to prefer
 * it over `POSTGRES_URL` now that the pooler works (see point 3).
 *
 * @param env - environment to read from.
 * @returns the first non-empty database URL, or the local SQLite default.
 */
export function resolveDatabaseUrl(env: Record<string, string | undefined>): string {
  for (const key of ["DATABASE_URL", "POSTGRES_URL_NON_POOLING", "POSTGRES_URL"] as const) {
    const value = env[key]?.trim();
    if (value) {
      return value;
    }
  }
  return "sqlite://storage/alumnigrad.db";
}

/**
 * Builds the configuration from environment variables.
 * @throws when `APP_SECRET` is missing or shorter than 32 characters, in every
 *   mode except `test` (where a test-only secret is used so the suite needs no
 *   real secret). There is no development fallback: an unset `NODE_ENV` used to
 *   silently run production with a publicly known secret.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const mode =
    env.NODE_ENV === "production" ? "production" : env.NODE_ENV === "test" ? "test" : "development";
  const appSecret = env.APP_SECRET ?? (mode === "test" ? TEST_APP_SECRET : "");
  if (appSecret.length < 32) {
    throw new Error("APP_SECRET must be set to at least 32 characters.");
  }
  return {
    env: mode,
    databaseUrl: resolveDatabaseUrl(env),
    listen: parseListen(env.LISTEN ?? "3000"),
    appSecret,
    trustProxy:
      env.TRUST_PROXY === "true" ? 1 : Math.max(0, Number.parseInt(env.TRUST_PROXY ?? "0", 10) || 0),
    themesDir: env.THEMES_DIR ?? join(import.meta.dir, "../../themes"),
    buildId: stableBuildId(pkg.version, env.BUILD_ID),
  };
}
