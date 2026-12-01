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
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, resolveDatabaseUrl } from "../../src/server/config";
import { MIGRATIONS_DIR } from "../../src/server/db/migrate";
import { assertVercelDatabase } from "../../src/server/vercel";

/** `APP_SECRET` must be at least 32 characters in every mode. */
const TEST_SECRET = "vercel-smoke-test-secret-0123456789abcdef";

/** Static import specifiers: `from "..."`, side-effect `import "..."`, `import("...")`. */
const STATIC_IMPORT = /(?:from\s+|import\s*\(\s*|import\s+)["'](\.[^"']+)["']/g;

/** Extensions tried for an extensionless relative import, in order. */
const IMPORT_EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"];

/**
 * Walks the static import graph from an entrypoint the way Vercel's file
 * tracing does: only files reachable through static relative imports are
 * "in the bundle". Dynamic paths (`Bun.file(join(dir, name))`, `readdir`)
 * are invisible to it, as are bare specifiers (`node:*`, packages).
 * @param entry - absolute path of the entrypoint file.
 * @param root - absolute repo root; returned paths are relative to it.
 * @returns repo-relative paths reachable from the entrypoint.
 */
async function traceStaticImports(entry: string, root: string): Promise<Set<string>> {
  const traced = new Set<string>();
  const queue: string[] = [entry];
  const exists = async (path: string): Promise<boolean> => {
    try {
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  };
  /** Resolves an extensionless relative import to a file, if one exists. */
  const resolve = async (spec: string, fromDir: string): Promise<string | null> => {
    const base = join(fromDir, spec);
    if (await exists(base)) return base;
    for (const ext of IMPORT_EXTENSIONS) if (await exists(base + ext)) return base + ext;
    for (const ext of IMPORT_EXTENSIONS)
      if (await exists(join(base, `index${ext}`))) return join(base, `index${ext}`);
    return null;
  };
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined) break;
    const rel = file.slice(root.length + 1);
    if (traced.has(rel)) continue;
    traced.add(rel);
    const source = await readFile(file, "utf8");
    for (const match of source.matchAll(STATIC_IMPORT)) {
      const spec = match[1];
      if (spec === undefined) continue;
      const resolved = await resolve(spec, join(file, ".."));
      if (resolved?.startsWith(root)) queue.push(resolved);
    }
  }
  return traced;
}

/**
 * Matches a path against a Vercel `includeFiles` glob (`*` within a segment,
 * `**` across segments).
 */
function globMatches(pattern: string, path: string): boolean {
  const source = pattern
    .split("**")
    .map((part) =>
      part
        .split("*")
        .map((segment) => segment.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join("[^/]*"),
    )
    .join(".*");
  return new RegExp(`^${source}$`).test(path);
}

/**
 * Expands a single `{a,b,c}` brace group in a Vercel glob into its
 * alternatives (Vercel `includeFiles` is one glob string, e.g.
 * `"{migrations/**,themes/**,locales/**}"`). Patterns without braces are
 * returned unchanged.
 */
function expandGlobBraces(pattern: string): string[] {
  const open = pattern.indexOf("{");
  const close = pattern.indexOf("}", open + 1);
  if (open === -1 || close === -1) return [pattern];
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  return pattern
    .slice(open + 1, close)
    .split(",")
    .map((alt) => `${head}${alt}${tail}`);
}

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
      functions?: Record<string, { maxDuration?: number; includeFiles?: string }>;
      regions?: string[];
    };
    expect(json.bunVersion).toBe("1.x");
    expect(json.buildCommand).toBe("bun run build");
    expect(json.functions?.["server.ts"]?.maxDuration).toBe(60);
    expect(json.regions).toContain("sin1");
  });

  test("static tracing from server.ts misses the runtime-read asset dirs", async () => {
    // Simulates Vercel's file tracing the way the platform documents it: a
    // function bundle contains only files reachable by static imports from
    // the entrypoint. The walk below mirrors that rule (relative `import` /
    // `export ... from` and static `import()` specifiers, extensionless
    // resolution included). Files read from disk at runtime through computed
    // paths (`Bun.file(join(...))`, `readdir`) are invisible to it.
    //
    // This is a simulation, not the real @vercel/nft: that package is not a
    // repo dependency, and no real `vercel build` can run here (the `vercel`
    // binary in this environment is an MCP wrapper, not the CLI, and there
    // is no Vercel login). The production failure it models is already
    // proven by the live error: the first deploy 503'd with
    // `ENOENT: scandir '/var/task/migrations'`.
    const root = join(import.meta.dir, "../..");
    const traced = await traceStaticImports(join(root, "server.ts"), root);
    // Sanity: the traversal works — source files ARE reachable from the entry.
    for (const src of [
      "src/server/app.ts",
      "src/server/config.ts",
      "src/server/db/migrate.ts",
      "src/server/http/theme-loader.ts",
    ])
      expect(traced.has(src)).toBe(true);
    // The failure mode: none of the runtime-read asset files is reachable.
    // (The core `locales/*.json` bundles are NOT in this list: the production
    // client statically imports them in `src/client/lib/i18n.ts`, so the
    // tracer reaches them through server.ts -> ssr -> App and they ship
    // inside the built client bundle. Migrations and theme files are still
    // read from disk at runtime only.)
    for (const asset of [
      "migrations/0001_baseline.sql",
      "migrations/0004_passkey_attestation.sql",
      "themes/default/theme.json",
      "themes/default/index.hbs",
      "themes/default/locales/en.json",
    ])
      expect(traced.has(asset)).toBe(false);
    // ...while the client-imported core bundles ARE statically reachable.
    for (const asset of ["locales/en.json", "locales/id.json"]) expect(traced.has(asset)).toBe(true);
  });

  test("includeFiles covers every runtime-read asset file", async () => {
    const root = join(import.meta.dir, "../..");
    const raw = await readFile(join(root, "vercel.json"), "utf8");
    const json = JSON.parse(raw) as {
      functions?: Record<string, { includeFiles?: string }>;
    };
    const includeFiles = json.functions?.["server.ts"]?.includeFiles;
    // Vercel's schema requires includeFiles to be a single glob string, not
    // an array — deployment dpl_5vnW (commit 106ff0e) failed schema
    // validation with exactly this error: "includeFiles should be string".
    expect(typeof includeFiles).toBe("string");
    const patterns = expandGlobBraces(includeFiles as string);
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`;
        if (entry.isDirectory()) await walk(rel);
        else files.push(rel);
      }
    };
    for (const dir of ["migrations", "themes", "locales"]) await walk(dir);
    expect(files.length).toBeGreaterThan(0);
    // Every asset file must match at least one includeFiles glob, or Vercel
    // would leave it out of the function bundle. This fails on the old
    // vercel.json (no includeFiles) and passes with the fix.
    for (const file of files)
      expect(patterns.some((pattern) => pattern !== undefined && globMatches(pattern, file))).toBe(true);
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
      // A fresh seed leaves site_url unconfigured (global): the app serves
      // on the request host with no redirect to a pinned domain.
      const home = await fetch(`${url}/`, { redirect: "manual" });
      expect(home.status).toBe(200);
      expect(home.headers.get("location")).toBeNull();
      // With the canonical Host, the same server answers JSON-RPC.
      const ping = await fetch(`${url}/api/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json", host: "alumni.owlgraduation.example" },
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
