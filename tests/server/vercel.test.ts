/**
 * Vercel deployment tests: the SQLite guard, the `vercel.json` shape, and a
 * live subprocess smoke test of the root `server.ts` entrypoint (the exact
 * module Vercel's Bun framework preset executes).
 *
 * A real `vercel deploy` is not run here (no Vercel account/login in this
 * environment); the subprocess smoke test is the closest local equivalent —
 * it boots the entrypoint over a scratch SQLite database and talks HTTP to
 * it. It is skipped automatically when `bun` cannot be found.
 */

import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, resolveDatabaseUrl } from "../../src/server/config";
import { MIGRATIONS_DIR } from "../../src/server/db/migrate";
import { assertVercelDatabase } from "../../src/server/vercel";

/** `APP_SECRET` must be at least 32 characters in every mode. */
const TEST_SECRET = "vercel-smoke-test-secret-0123456789abcdef";

describe("vercel sqlite guard", () => {
  test("refuses SQLite when VERCEL=1", () => {
    const config = loadConfig({ NODE_ENV: "test", APP_SECRET: TEST_SECRET });
    expect(() => assertVercelDatabase(config, { VERCEL: "1" })).toThrow(/DATABASE_URL must be PostgreSQL/);
  });

  test("allows PostgreSQL when VERCEL=1", () => {
    const config = loadConfig({
      NODE_ENV: "test",
      APP_SECRET: TEST_SECRET,
      DATABASE_URL: "postgres://user:pass@db.example.invalid:5432/alumnigrad",
    });
    expect(() => assertVercelDatabase(config, { VERCEL: "1" })).not.toThrow();
  });

  test("allows SQLite locally (no VERCEL marker)", () => {
    const config = loadConfig({ NODE_ENV: "test", APP_SECRET: TEST_SECRET });
    expect(() => assertVercelDatabase(config)).not.toThrow();
  });
});

describe("database URL resolution (Vercel Supabase integration)", () => {
  const PG_DIRECT = "postgres://user:pass@db.example.invalid:5432/alumnigrad";
  const PG_POOLED = "postgres://user:pass@pooler.example.invalid:6543/alumnigrad";

  test("DATABASE_URL wins over the integration vars", () => {
    expect(
      resolveDatabaseUrl({
        DATABASE_URL: PG_DIRECT,
        POSTGRES_URL_NON_POOLING: PG_POOLED,
        POSTGRES_URL: PG_POOLED,
      }),
    ).toBe(PG_DIRECT);
    expect(
      loadConfig({
        NODE_ENV: "test",
        APP_SECRET: TEST_SECRET,
        DATABASE_URL: PG_DIRECT,
        POSTGRES_URL_NON_POOLING: PG_POOLED,
      }).databaseUrl,
    ).toBe(PG_DIRECT);
  });

  test("POSTGRES_URL_NON_POOLING is used when DATABASE_URL is unset", () => {
    expect(resolveDatabaseUrl({ POSTGRES_URL_NON_POOLING: PG_DIRECT, POSTGRES_URL: PG_POOLED })).toBe(
      PG_DIRECT,
    );
  });

  test("POSTGRES_URL is used when it is the only integration var", () => {
    expect(resolveDatabaseUrl({ POSTGRES_URL: PG_POOLED })).toBe(PG_POOLED);
  });

  test("no vars falls back to the local SQLite default", () => {
    expect(resolveDatabaseUrl({})).toBe("sqlite://storage/alumnigrad.db");
    expect(loadConfig({ NODE_ENV: "test", APP_SECRET: TEST_SECRET }).databaseUrl).toBe(
      "sqlite://storage/alumnigrad.db",
    );
  });

  test("empty values are ignored, not treated as a URL", () => {
    expect(resolveDatabaseUrl({ DATABASE_URL: "  ", POSTGRES_URL: PG_POOLED })).toBe(PG_POOLED);
  });

  test("POSTGRES_PRISMA_URL alone does not resolve a database", () => {
    // Deliberately unsupported: Prisma-oriented pooled URL, pooling mode unverified.
    expect(resolveDatabaseUrl({ POSTGRES_PRISMA_URL: PG_POOLED })).toBe("sqlite://storage/alumnigrad.db");
  });

  test("guard still refuses SQLite on Vercel with no DB vars set", () => {
    const config = loadConfig({ NODE_ENV: "test", APP_SECRET: TEST_SECRET });
    expect(config.databaseUrl).toBe("sqlite://storage/alumnigrad.db");
    expect(() => assertVercelDatabase(config, { VERCEL: "1" })).toThrow(/POSTGRES_URL_NON_POOLING/);
  });

  test("guard passes on Vercel when only the integration vars are set", () => {
    const config = loadConfig({
      NODE_ENV: "test",
      APP_SECRET: TEST_SECRET,
      POSTGRES_URL_NON_POOLING: PG_DIRECT,
    });
    expect(config.databaseUrl).toBe(PG_DIRECT);
    expect(() => assertVercelDatabase(config, { VERCEL: "1" })).not.toThrow();
  });
});

describe("vercel.json", () => {
  test("declares the Bun runtime and the server entrypoint", async () => {
    const raw = await readFile(join(import.meta.dir, "../../vercel.json"), "utf8");
    const json = JSON.parse(raw) as {
      bunVersion?: string;
      buildCommand?: string;
      functions?: Record<string, { maxDuration?: number; includeFiles?: string | string[] }>;
      regions?: string[];
    };
    expect(json.bunVersion).toBe("1.x");
    expect(json.buildCommand).toBe("bun run build");
    expect(json.functions?.["server.ts"]?.maxDuration).toBe(60);
    expect(json.regions).toContain("sin1");
  });

  test("bundles the runtime-read asset dirs into the server function", async () => {
    // Vercel only deploys files the code statically imports; the server reads
    // migrations, themes and locales from disk at runtime, so without
    // includeFiles the first deploy 503'd with
    // `ENOENT: scandir '/var/task/migrations'`. See
    // https://vercel.com/docs/projects/project-configuration/vercel-json#functions
    const raw = await readFile(join(import.meta.dir, "../../vercel.json"), "utf8");
    const json = JSON.parse(raw) as {
      functions?: Record<string, { includeFiles?: string | string[] }>;
    };
    const includeFiles = json.functions?.["server.ts"]?.includeFiles;
    const patterns = Array.isArray(includeFiles) ? includeFiles : [includeFiles];
    for (const dir of ["migrations", "themes", "locales"]) {
      expect(patterns).toContain(`${dir}/**`);
    }
  });

  test("the migrations dir the boot uses lists 0001-0004", async () => {
    const files = (await readdir(MIGRATIONS_DIR)).sort();
    expect(files).toEqual([
      "0001_baseline.sql",
      "0002_i18n_timezone.sql",
      "0003_search_index.sql",
      "0004_passkey_attestation.sql",
    ]);
  });

  test("the server entrypoint exists at the repo root", async () => {
    const entry = await readFile(join(import.meta.dir, "../../server.ts"), "utf8");
    expect(entry).toContain("Bun.serve(");
    expect(entry).toContain("assertVercelDatabase");
  });
});

describe("server.ts smoke test", () => {
  /** A free loopback port (port 0 is rejected by `parseListen`, so ask the OS). */
  const freePort = (): Promise<number> =>
    new Promise((resolve) => {
      const listener = createServer();
      listener.listen(0, "127.0.0.1", () => {
        const port = (listener.address() as { port: number }).port;
        listener.close(() => resolve(port));
      });
    });

  /**
   * Spawns `bun server.ts` in a scratch directory and waits until
   * `/healthz` answers (or the process exits, for the guard case).
   * Readiness is polled over HTTP rather than read from the child's
   * stdout, which is block-buffered when piped.
   */
  const bootServer = async (extraEnv: Record<string, string>) => {
    const dir = await mkdtemp(join(tmpdir(), "alumnigrad-vercel-"));
    const port = await freePort();
    const proc = spawn("bun", ["server.ts"], {
      cwd: join(import.meta.dir, "../.."),
      env: {
        ...process.env,
        NODE_ENV: "test",
        APP_SECRET: TEST_SECRET,
        DATABASE_URL: `sqlite://${join(dir, "smoke.db")}`,
        LISTEN: `127.0.0.1:${port}`,
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    proc.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    // "close" (not "exit") fires after stdio is flushed, so `output` is
    // complete by the time this flips.
    let closed = false;
    proc.once("close", () => {
      closed = true;
    });
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 30_000;
    let url: string | null = null;
    while (Date.now() < deadline) {
      if (closed) break;
      try {
        const res = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(1000) });
        if (res.status === 200) {
          url = base;
          break;
        }
      } catch {
        // Not up yet.
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    /** Stops the child (no-op when it already exited) and removes the scratch dir. */
    const stop = async () => {
      if (!closed && proc.exitCode === null) {
        proc.kill("SIGTERM");
        await Promise.race([
          new Promise((resolve) => proc.once("close", resolve)),
          new Promise((resolve) => setTimeout(resolve, 5000)),
        ]);
        if (proc.exitCode === null) proc.kill("SIGKILL");
      }
      await rm(dir, { recursive: true, force: true });
    };
    return { url, output: () => output, stop };
  };

  test("serves /healthz and routes through the canonical host check", async () => {
    const { url, stop } = await bootServer({});
    try {
      expect(url).not.toBeNull();
      const health = await fetch(`${url}/healthz`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ ok: true });
      // Default seed: site_url https://alumni.nit.ac.id, host_mode
      // force_redirect — a request to the ephemeral host is 308'd to it.
      const home = await fetch(`${url}/`, { redirect: "manual" });
      expect(home.status).toBe(308);
      expect(home.headers.get("location")).toBe("https://alumni.nit.ac.id/");
      // With the canonical Host, the same server answers JSON-RPC.
      const ping = await fetch(`${url}/api/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", host: "alumni.nit.ac.id" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "system.ping", params: {} }),
      });
      expect(ping.status).toBe(200);
      expect(await ping.json()).toMatchObject({ result: { pong: true } });
    } finally {
      await stop();
    }
  }, 60_000);

  test("refuses to boot on SQLite when VERCEL=1", async () => {
    const { url, output, stop } = await bootServer({ VERCEL: "1" });
    try {
      expect(url).toBeNull();
      expect(output()).toContain("DATABASE_URL must be PostgreSQL");
    } finally {
      await stop();
    }
  }, 60_000);
});
