/** Campaigns + donations RPC tests: validation, receipts, donor isolation. */
import { describe, expect, test } from "bun:test";
import { createMember } from "../../src/server/accounts";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import { listDonations } from "../../src/server/content/campaigns";
import type { RpcRegistry } from "../../src/server/rpc/core";
import { campaignMethods } from "../../src/server/rpc/methods/campaigns";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";
import { bootApp, PASSWORD, SITE } from "./helpers";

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
  const loginRaw = async (scope: "users" | "members", login: string) => {
    const res = await fetch(
      new Request(`${SITE}/api/rpc`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "auth.login",
          params: { scope, login, password: PASSWORD },
        }),
      }),
    );
    const body = (await res.json()) as { result?: { csrfToken: string } };
    return { cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "", csrf: body.result?.csrfToken ?? "" };
  };
  const bossId = await base.userId("boss", ["superadmin"]);
  const boss = await base.login("users", "boss@owlgraduation.example");
  return { ...base, rpc, loginRaw, bossId, boss };
}

describe("campaign.list / campaign.get / campaign.create", () => {
  test("creates drafts, validates goal and endsAt, lists by status", async () => {
    const { db, rpc, boss } = await boot(campaignMethods);
    const badGoal = await rpc("campaign.create", { title: "X", goalAmount: 0 }, boss);
    expect(badGoal.error?.code).toBe(-32602);
    const badEnds = await rpc("campaign.create", { title: "X", goalAmount: 10, endsAt: "not-a-date" }, boss);
    expect(badEnds.error?.code).toBe(-32602);
    const created = await rpc(
      "campaign.create",
      { title: "Beasiswa 2026", goalAmount: 100000000, endsAt: "2026-12-31T00:00:00.000Z" },
      boss,
    );
    expect(created.error).toBeUndefined();
    expect((created.result as Loose).status).toBe("draft");
    expect((created.result as Loose).raisedAmount).toBe(0);
    const got = await rpc("campaign.get", { id: (created.result as Loose).id as string }, boss);
    expect((got.result as Loose).title).toBe("Beasiswa 2026");
    const missing = await rpc("campaign.get", { id: "00000000-0000-0000-0000-000000000000" }, boss);
    expect(missing.error?.code).toBe(-32005);
    const drafts = await rpc("campaign.list", { status: "draft" }, boss);
    expect(drafts.result?.total).toBe(1);
    await db.close();
  });
});

describe("donation.create / donation.list", () => {
  test("issues receipts, rejects bad amounts and draft campaigns", async () => {
    const { db, rpc, boss, site, loginRaw } = await boot(campaignMethods);
    const memberId = await createMember(
      db,
      {
        email: "donor@owlgraduation.example",
        displayName: "Donor",
        organization: null,
        password: PASSWORD,
        status: "active",
      },
      site,
    );
    const memberAuth = await loginRaw("members", "donor@owlgraduation.example");
    const created = await rpc("campaign.create", { title: "Beasiswa 2026", goalAmount: 100000000 }, boss);
    const campaignId = (created.result as Loose).id as string;
    await db.sql`UPDATE campaigns SET status = 'active' WHERE id = ${campaignId}`;
    const negative = await rpc(
      "donation.create",
      { campaignId, donorDisplay: "Donor", amount: -5 },
      memberAuth,
    );
    expect(negative.error?.code).toBe(-32602);
    const donated = await rpc(
      "donation.create",
      { campaignId, donorDisplay: "Donor Anonim", amount: 250000 },
      memberAuth,
    );
    expect(donated.error).toBeUndefined();
    expect((donated.result as Loose).receiptNumber).toMatch(/^RCPT-\d{8}-[0-9A-F]{8}$/);
    expect((donated.result as Loose).memberId).toBe(memberId);
    expect((donated.result as Loose).userId).toBeNull();
    // A draft campaign refuses donations.
    const draft = await rpc("campaign.create", { title: "Draft", goalAmount: 1000 }, boss);
    const refused = await rpc(
      "donation.create",
      { campaignId: (draft.result as Loose).id as string, donorDisplay: "D", amount: 100 },
      memberAuth,
    );
    expect(refused.error?.code).toBe(-32009);
    // Superadmin sees all donations; the raised total reflects the donation.
    const all = await rpc("donation.list", { campaignId }, boss);
    expect(all.result?.total).toBe(1);
    const campaign = await rpc("campaign.get", { id: campaignId }, boss);
    expect((campaign.result as Loose).raisedAmount).toBe(250000);
    await db.close();
  });

  test("donor isolation: a non-superadmin caller sees only their own donations", async () => {
    const { db, rpc, boss, bossId, userId } = await boot(campaignMethods);
    const otherId = await userId("other", ["user"]);
    const created = await rpc("campaign.create", { title: "Beasiswa", goalAmount: 1000 }, boss);
    const campaignId = (created.result as Loose).id as string;
    await db.sql`INSERT INTO donations (id, campaign_id, user_id, member_id, donor_display, amount, receipt_number, donated_at)
      VALUES ('d0000000-0000-0000-0000-000000000001', ${campaignId}, ${bossId}, NULL, 'Boss', 100, 'RCPT-20260101-AAAA0001', '2026-01-01 00:00:00.000'),
             ('d0000000-0000-0000-0000-000000000002', ${campaignId}, ${otherId}, NULL, 'Other', 200, 'RCPT-20260101-AAAA0002', '2026-01-01 00:00:00.000')`;
    const mine = await listDonations(db, campaignId, bossId, false, 20, 0);
    expect(mine.total).toBe(1);
    expect((mine.items[0] as unknown as Loose).donorDisplay).toBe("Boss");
    const all = await listDonations(db, campaignId, bossId, true, 20, 0);
    expect(all.total).toBe(2);
    await db.close();
  });
});
