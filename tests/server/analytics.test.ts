/** Analytics RPC + CSV tests: daily metrics, overview counts, RFC 4180 escaping. */
import { describe, expect, test } from "bun:test";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import { csvField, toCsv } from "../../src/server/content/analytics";
import type { RpcRegistry } from "../../src/server/rpc/core";
import { analyticsMethods } from "../../src/server/rpc/methods/analytics";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";
import { bootApp, SITE } from "./helpers";

type Loose = Record<string, unknown>;
type Auth = { cookie: string; csrf: string };
type Rpc = (
  method: string,
  params?: object,
  auth?: Auth,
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
  const rpc: Rpc = async (method, params = {}, auth) => {
    const res = await fetch(
      new Request(`${SITE}/api/rpc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(auth ? { cookie: auth.cookie, "x-csrf-token": auth.csrf } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    return (await res.json()) as { result?: Loose; error?: { code: number; message: string } };
  };
  const bossId = await base.userId("boss", ["superadmin"]);
  const boss = await base.login("users", "boss@owlgraduation.example");
  return { ...base, rpc, bossId, boss };
}

describe("analytics.daily", () => {
  test("reads analytics_daily for a range, validates dates and range order", async () => {
    const { db, rpc, boss } = await boot(analyticsMethods);
    await db.sql`INSERT INTO analytics_daily (id, date, metric, value, updated_at)
      VALUES ('a0000000-0000-0000-0000-000000000001', '2026-11-30', 'page_view', 120, '2026-11-30 00:00:00.000'),
             ('a0000000-0000-0000-0000-000000000002', '2026-12-01', 'page_view', 150, '2026-12-01 00:00:00.000'),
             ('a0000000-0000-0000-0000-000000000003', '2026-12-01', 'sign_up', 4, '2026-12-01 00:00:00.000')`;
    const daily = await rpc("analytics.daily", { from: "2026-11-30", to: "2026-12-01" }, boss);
    expect(daily.error).toBeUndefined();
    expect((daily.result as unknown as unknown[]).length).toBe(3);
    const onlySignups = await rpc(
      "analytics.daily",
      { from: "2026-12-01", to: "2026-12-01", metric: "sign_up" },
      boss,
    );
    expect((onlySignups.result as unknown as unknown[]).length).toBe(1);
    const badDate = await rpc("analytics.daily", { from: "01/12/2026" }, boss);
    expect(badDate.error?.code).toBe(-32602);
    const reversed = await rpc("analytics.daily", { from: "2026-12-02", to: "2026-12-01" }, boss);
    expect(reversed.error?.code).toBe(-32602);
    await db.close();
  });
});

describe("analytics.overview / analytics.export", () => {
  test("counts entities and exports a CSV with both sections", async () => {
    const { db, rpc, boss } = await boot(analyticsMethods);
    await db.sql`INSERT INTO analytics_daily (id, date, metric, value, updated_at)
      VALUES ('a0000000-0000-0000-0000-000000000001', '2026-12-01', 'page_view', 150, '2026-12-01 00:00:00.000')`;
    const overview = await rpc("analytics.overview", {}, boss);
    expect(overview.error).toBeUndefined();
    expect((overview.result as Loose).users).toBe(1);
    expect((overview.result as Loose).donationTotal).toBe(0);
    const exported = await rpc("analytics.export", { from: "2026-12-01", to: "2026-12-01" }, boss);
    expect(exported.error).toBeUndefined();
    const csv = String((exported.result as Loose).csv);
    expect(csv).toContain("section,metric,value");
    expect(csv).toContain("overview,users,1");
    expect(csv).toContain("daily,2026-12-01,page_view,150");
    expect(typeof (exported.result as Loose).generatedAt).toBe("string");
    await db.close();
  });
});

describe("CSV escaping (RFC 4180)", () => {
  test("quotes fields with commas, quotes and newlines; leaves plain fields bare", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField("has,comma")).toBe('"has,comma"');
    expect(csvField('has "quote"')).toBe('"has ""quote"""');
    expect(csvField("line1\nline2")).toBe('"line1\nline2"');
    expect(csvField(null)).toBe("");
    expect(csvField(42)).toBe("42");
    expect(toCsv(["a", "b"], [["x,y", 'q"q']])).toBe('a,b\r\n"x,y","q""q"\r\n');
  });
});
