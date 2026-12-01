/** Newsletter RPC tests: segments, queue dispatch, open/click tracking. */
import { afterEach, describe, expect, test } from "bun:test";
import { createMember } from "../../src/server/accounts";
import { createApp } from "../../src/server/app";
import { encryptSecret } from "../../src/server/auth/crypto";
import { loadConfig, TEST_APP_SECRET } from "../../src/server/config";
import { type Db, newId } from "../../src/server/db";
import type { RpcRegistry } from "../../src/server/rpc/core";
import { newsletterMethods } from "../../src/server/rpc/methods/newsletter";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";
import { bootApp, PASSWORD, SITE } from "./helpers";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Inserts an active Resend provider and stubs fetch to record every send. */
async function stubResend(db: Db, failOnCall?: number): Promise<{ calls: { to: string }[] }> {
  const calls: { to: string }[] = [];
  await db.sql`INSERT INTO email_providers (id, kind, config_encrypted, is_active)
    VALUES (${newId()}, 'resend', ${encryptSecret(TEST_APP_SECRET, JSON.stringify({ apiKey: "re_123", from: "noreply@owlgraduation.example" }))}, 1)`;
  let n = 0;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    n += 1;
    const body = JSON.parse(String(init?.body ?? "{}")) as { to?: string };
    calls.push({ to: String(body.to ?? "") });
    if (failOnCall !== undefined && n === failOnCall) {
      return new Response(JSON.stringify({ message: "boom" }), { status: 500 });
    }
    return new Response(JSON.stringify({ id: `msg-${n}` }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { calls };
}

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

describe("newsletter.create / newsletter.list", () => {
  test("validates segment and scheduledAt, stores drafts and scheduled rows", async () => {
    const { db, rpc, boss } = await boot(newsletterMethods);
    const badSegment = await rpc("newsletter.create", { subject: "S", segment: "everyone", body: "B" }, boss);
    expect(badSegment.error?.code).toBe(-32602);
    const badDate = await rpc(
      "newsletter.create",
      { subject: "S", segment: "all", body: "B", scheduledAt: "tomorrow" },
      boss,
    );
    expect(badDate.error?.code).toBe(-32602);
    const draft = await rpc(
      "newsletter.create",
      { subject: "Kabar Alumni", segment: "all", body: "<p>Halo</p>" },
      boss,
    );
    expect(draft.error).toBeUndefined();
    expect((draft.result as Loose).status).toBe("draft");
    const scheduled = await rpc(
      "newsletter.create",
      { subject: "Edisi Desember", segment: "alumni", body: "B", scheduledAt: "2026-12-15T09:00:00.000Z" },
      boss,
    );
    expect((scheduled.result as Loose).status).toBe("scheduled");
    const list = await rpc("newsletter.list", {}, boss);
    expect(list.result?.total).toBe(2);
    await db.close();
  });
});

describe("newsletter.send", () => {
  test("delivers through the active provider, counts recipients per segment, rejects resend", async () => {
    const { db, rpc, boss, site, userId } = await boot(newsletterMethods);
    const { calls } = await stubResend(db);
    const alumId = await userId("alum", ["user"]);
    await db.sql`UPDATE users SET is_verified_alumni = 1 WHERE id = ${alumId}`;
    await createMember(
      db,
      {
        email: "member@owlgraduation.example",
        displayName: "Member",
        organization: null,
        password: PASSWORD,
        status: "active",
      },
      site,
    );
    const mk = async (segment: string) => {
      const created = await rpc("newsletter.create", { subject: `S-${segment}`, segment, body: "B" }, boss);
      return (created.result as Loose).id as string;
    };
    const alumniId = await mk("alumni");
    const sentAlumni = await rpc("newsletter.send", { id: alumniId }, boss);
    expect(sentAlumni.error).toBeUndefined();
    expect((sentAlumni.result as Loose).status).toBe("sent");
    expect((sentAlumni.result as Loose).recipientCount).toBe(1);
    expect((sentAlumni.result as Loose).deliveredCount).toBe(1);
    expect((sentAlumni.result as Loose).failedCount).toBe(0);
    expect(typeof (sentAlumni.result as Loose).sentAt).toBe("string");
    expect(calls.map((c) => c.to)).toEqual(["alum@owlgraduation.example"]);
    const resend = await rpc("newsletter.send", { id: alumniId }, boss);
    expect(resend.error?.code).toBe(-32009);
    const membersId = await mk("members");
    const sentMembers = await rpc("newsletter.send", { id: membersId }, boss);
    expect((sentMembers.result as Loose).recipientCount).toBe(1);
    expect((sentMembers.result as Loose).deliveredCount).toBe(1);
    const allId = await mk("all");
    const sentAll = await rpc("newsletter.send", { id: allId }, boss);
    expect((sentAll.result as Loose).recipientCount).toBe(2);
    expect((sentAll.result as Loose).deliveredCount).toBe(2);
    expect(calls).toHaveLength(4);
    const missing = await rpc("newsletter.send", { id: "00000000-0000-0000-0000-000000000000" }, boss);
    expect(missing.error?.code).toBe(-32005);
    await db.close();
  });

  test("without a provider the send fails, the row stays a draft, and retry works", async () => {
    const { db, rpc, boss, userId } = await boot(newsletterMethods);
    const alumId = await userId("alum", ["user"]);
    await db.sql`UPDATE users SET is_verified_alumni = 1 WHERE id = ${alumId}`;
    const created = await rpc("newsletter.create", { subject: "S", segment: "alumni", body: "B" }, boss);
    const id = (created.result as Loose).id as string;
    const failed = await rpc("newsletter.send", { id }, boss);
    expect(failed.error?.code).toBe(-32603);
    const list = await rpc("newsletter.list", {}, boss);
    expect(((list.result as Loose).items as Loose[])[0]?.status).toBe("draft");
    const { calls } = await stubResend(db);
    const retried = await rpc("newsletter.send", { id }, boss);
    expect(retried.error).toBeUndefined();
    expect((retried.result as Loose).status).toBe("sent");
    expect((retried.result as Loose).deliveredCount).toBe(1);
    expect(calls).toHaveLength(1);
    await db.close();
  });

  test("a partial provider failure still marks sent and reports delivered/failed", async () => {
    const { db, rpc, boss, site, userId } = await boot(newsletterMethods);
    const alumId = await userId("alum", ["user"]);
    await db.sql`UPDATE users SET is_verified_alumni = 1 WHERE id = ${alumId}`;
    await createMember(
      db,
      {
        email: "member@owlgraduation.example",
        displayName: "Member",
        organization: null,
        password: PASSWORD,
        status: "active",
      },
      site,
    );
    await stubResend(db, 2);
    const created = await rpc("newsletter.create", { subject: "S", segment: "all", body: "B" }, boss);
    const id = (created.result as Loose).id as string;
    const sent = await rpc("newsletter.send", { id }, boss);
    expect(sent.error).toBeUndefined();
    expect((sent.result as Loose).status).toBe("sent");
    expect((sent.result as Loose).recipientCount).toBe(2);
    expect((sent.result as Loose).deliveredCount).toBe(1);
    expect((sent.result as Loose).failedCount).toBe(1);
    await db.close();
  });

  test("dryRun reports recipients without sending or changing state", async () => {
    const { db, rpc, boss, userId } = await boot(newsletterMethods);
    const { calls } = await stubResend(db);
    const alumId = await userId("alum", ["user"]);
    await db.sql`UPDATE users SET is_verified_alumni = 1 WHERE id = ${alumId}`;
    const created = await rpc("newsletter.create", { subject: "S", segment: "alumni", body: "B" }, boss);
    const id = (created.result as Loose).id as string;
    const preview = await rpc("newsletter.send", { id, dryRun: true }, boss);
    expect(preview.error).toBeUndefined();
    expect((preview.result as Loose).status).toBe("draft");
    expect((preview.result as Loose).recipientCount).toBe(1);
    expect((preview.result as Loose).deliveredCount).toBe(0);
    expect(calls).toHaveLength(0);
    const list = await rpc("newsletter.list", {}, boss);
    expect(((list.result as Loose).items as Loose[])[0]?.status).toBe("draft");
    await db.close();
  });

  test("a person holding both accounts gets one email, not two", async () => {
    const { db, rpc, boss, site, userId } = await boot(newsletterMethods);
    const { calls } = await stubResend(db);
    const alumId = await userId("alum", ["user"]);
    await db.sql`UPDATE users SET is_verified_alumni = 1 WHERE id = ${alumId}`;
    const alumEmail = "alum@owlgraduation.example";
    await createMember(
      db,
      {
        email: alumEmail,
        displayName: "Same Person",
        organization: null,
        password: PASSWORD,
        status: "active",
      },
      site,
    );
    const created = await rpc("newsletter.create", { subject: "S", segment: "all", body: "B" }, boss);
    const id = (created.result as Loose).id as string;
    const sent = await rpc("newsletter.send", { id }, boss);
    expect((sent.result as Loose).recipientCount).toBe(1);
    expect((sent.result as Loose).deliveredCount).toBe(1);
    expect(calls).toHaveLength(1);
    await db.close();
  });
});

describe("newsletter.trackOpen / newsletter.trackClick", () => {
  test("records opens and clicks in the audit trail without sending email", async () => {
    const { db, rpc, boss } = await boot(newsletterMethods);
    const created = await rpc("newsletter.create", { subject: "S", segment: "all", body: "B" }, boss);
    const id = (created.result as Loose).id as string;
    const ghost = await rpc("newsletter.trackOpen", {
      newsletterId: "00000000-0000-0000-0000-000000000000",
      subscriber: "a@b.c",
    });
    expect(ghost.error?.code).toBe(-32005);
    const open = await rpc("newsletter.trackOpen", {
      newsletterId: id,
      subscriber: "reader@owlgraduation.example",
    });
    expect(open.error).toBeUndefined();
    expect((open.result as Loose).gif).toMatch(/^data:image\/gif;base64,/);
    const badClick = await rpc("newsletter.trackClick", {
      newsletterId: id,
      subscriber: "reader@owlgraduation.example",
      url: "javascript:alert(1)",
    });
    expect(badClick.error?.code).toBe(-32602);
    const click = await rpc("newsletter.trackClick", {
      newsletterId: id,
      subscriber: "reader@owlgraduation.example",
      url: "https://alumni.owlgraduation.example/events/open-house",
    });
    expect((click.result as Loose).redirectUrl).toBe(
      "https://alumni.owlgraduation.example/events/open-house",
    );
    const rows =
      await db.sql`SELECT action FROM audit_logs WHERE resource_type = 'newsletter' AND resource_id = ${id} AND action IN ('newsletter.open', 'newsletter.click') ORDER BY action`;
    expect(rows.map((r: Record<string, unknown>) => r.action)).toEqual([
      "newsletter.click",
      "newsletter.open",
    ]);
    await db.close();
  });
});
