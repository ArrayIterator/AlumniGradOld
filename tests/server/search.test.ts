/** Global search RPC tests: cross-entity ranking, LIKE escaping, cursor paging. */
import { describe, expect, test } from "bun:test";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import type { RpcRegistry } from "../../src/server/rpc/core";
import { searchMethods } from "../../src/server/rpc/methods/search";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";
import { bootApp, SITE } from "./helpers";

type Loose = Record<string, unknown>;
type Rpc = (
  method: string,
  params?: object,
) => Promise<{
  result?: Loose;
  error?: { code: number; message: string };
}>;

async function boot(extra: RpcRegistry) {
  const base = await bootApp();
  const settings = new SettingsStore(base.db);
  const fetch = createApp(
    { db: base.db, config: loadConfig({ NODE_ENV: "test" }), settings, limiter: new MemoryRateLimiter() },
    { ...registry, ...extra },
  );
  const rpc: Rpc = async (method, params = {}) => {
    const res = await fetch(
      new Request(`${SITE}/api/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    return (await res.json()) as { result?: Loose; error?: { code: number; message: string } };
  };
  return { ...base, rpc };
}

async function seedGathering(db: import("../../src/server/db").Db) {
  await db.sql`INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at)
    VALUES ('e0000000-0000-0000-0000-000000000001', 'post', 'Alumni Gathering 2026', 'alumni-gathering-2026', 'Reuni akbar', 'Acara gathering alumni', 'published', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000')`;
  await db.sql`INSERT INTO events (id, slug, title, summary, starts_at, audience, capacity, status, created_at)
    VALUES ('e0000000-0000-0000-0000-000000000002', 'gathering-night', 'Alumni Gathering Night', 'Malam gathering', '2026-12-05 18:00:00.000', 'public', 100, 'published', '2026-11-20 10:00:00.000')`;
  await db.sql`INSERT INTO jobs (id, title, company, location, employment_type, status, posted_at)
    VALUES ('e0000000-0000-0000-0000-000000000003', 'Gathering Coordinator', 'Acme', 'Jakarta', 'full_time', 'open', '2026-11-25 10:00:00.000')`;
}

describe("search.global", () => {
  test("ranks articles, then events, then jobs, and filters by type", async () => {
    const { db, rpc } = await boot(searchMethods);
    await seedGathering(db);
    const res = await rpc("search.global", { q: "Gathering" });
    expect(res.error).toBeUndefined();
    expect(res.result?.total).toBe(3);
    const types = ((res.result?.items as Loose[]) ?? []).map((i) => i.type);
    expect(types).toEqual(["article", "event", "job"]);
    const jobsOnly = await rpc("search.global", { q: "Gathering", types: ["job"] });
    expect(jobsOnly.result?.total).toBe(1);
    expect((((jobsOnly.result as Loose).items as Loose[])[0] as Loose).type).toBe("job");
    await db.close();
  });

  test("escapes LIKE wildcards in the query instead of interpreting them", async () => {
    const { db, rpc } = await boot(searchMethods);
    await db.sql`INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at)
      VALUES ('e0000000-0000-0000-0000-000000000004', 'post', '100% Alumni', 'seratus-persen', 'x', 'Beasiswa 100% untuk alumni', 'published', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000'),
             ('e0000000-0000-0000-0000-000000000005', 'post', 'Kabar Alumni', 'kabar-alumni', 'x', 'Kabar biasa tanpa persen', 'published', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000')`;
    const literal = await rpc("search.global", { q: "100%" });
    expect(literal.error).toBeUndefined();
    expect(literal.result?.total).toBe(1);
    // A bare "%" matches only the article containing a literal percent — an
    // unescaped "%" would have matched both articles.
    const wildcard = await rpc("search.global", { q: "%" });
    expect(wildcard.result?.total).toBe(1);
    const underscore = await rpc("search.global", { q: "_" });
    expect(underscore.result?.total).toBe(0);
    await db.close();
  });

  test("paginates with opaque cursors and enforces the limit cap", async () => {
    const { db, rpc } = await boot(searchMethods);
    for (let i = 1; i <= 3; i++) {
      await db.sql`INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, published_at, created_at, updated_at)
        VALUES (${`e0000000-0000-0000-0000-00000000001${i}`}, 'post', ${`Kabar ${i} Gathering`}, ${`kabar-${i}`}, 'x', 'gathering', 'published', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000', '2026-11-20 10:00:00.000')`;
    }
    const page1 = await rpc("search.global", { q: "Gathering", limit: 2 });
    expect((((page1.result as Loose).items as unknown[]) ?? []).length).toBe(2);
    expect(typeof page1.result?.nextCursor).toBe("string");
    const page2 = await rpc("search.global", {
      q: "Gathering",
      limit: 2,
      cursor: page1.result?.nextCursor as string,
    });
    expect(((page2.result?.items as unknown[]) ?? []).length).toBe(1);
    expect(page2.result?.nextCursor).toBeNull();
    const badCursor = await rpc("search.global", { q: "Gathering", cursor: "!!!bad!!!" });
    expect(badCursor.error?.code).toBe(-32602);
    const tooBig = await rpc("search.global", { q: "Gathering", limit: 101 });
    expect(tooBig.error?.code).toBe(-32602);
    const badTypes = await rpc("search.global", { q: "Gathering", types: ["user"] });
    expect(badTypes.error?.code).toBe(-32602);
    await db.close();
  });
});
