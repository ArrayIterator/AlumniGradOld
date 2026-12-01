/** Newsletter RPC tests: segments, queue dispatch, open/click tracking. */
import { describe, expect, test } from "bun:test";
import { createMember } from "../../src/server/accounts";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import type { RpcRegistry } from "../../src/server/rpc/core";
import { newsletterMethods } from "../../src/server/rpc/methods/newsletter";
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
  const bossId = await base.userId("boss", ["superadmin"]);
  const boss = await base.login("users", "boss@nit.ac.id");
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
  test("moves draft through sending to sent, counts recipients per segment, rejects resend", async () => {
    const { db, rpc, boss, site, userId } = await boot(newsletterMethods);
    const alumId = await userId("alum", ["user"]);
    await db.sql`UPDATE users SET is_verified_alumni = 1 WHERE id = ${alumId}`;
    await createMember(
      db,
      {
        email: "member@nit.ac.id",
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
    expect(typeof (sentAlumni.result as Loose).sentAt).toBe("string");
    const resend = await rpc("newsletter.send", { id: alumniId }, boss);
    expect(resend.error?.code).toBe(-32009);
    const membersId = await mk("members");
    const sentMembers = await rpc("newsletter.send", { id: membersId }, boss);
    expect((sentMembers.result as Loose).recipientCount).toBe(1);
    const allId = await mk("all");
    const sentAll = await rpc("newsletter.send", { id: allId }, boss);
    expect((sentAll.result as Loose).recipientCount).toBe(2);
    const missing = await rpc("newsletter.send", { id: "00000000-0000-0000-0000-000000000000" }, boss);
    expect(missing.error?.code).toBe(-32005);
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
    const open = await rpc("newsletter.trackOpen", { newsletterId: id, subscriber: "reader@nit.ac.id" });
    expect(open.error).toBeUndefined();
    expect((open.result as Loose).gif).toMatch(/^data:image\/gif;base64,/);
    const badClick = await rpc("newsletter.trackClick", {
      newsletterId: id,
      subscriber: "reader@nit.ac.id",
      url: "javascript:alert(1)",
    });
    expect(badClick.error?.code).toBe(-32602);
    const click = await rpc("newsletter.trackClick", {
      newsletterId: id,
      subscriber: "reader@nit.ac.id",
      url: "https://alumni.nit.ac.id/events/open-house",
    });
    expect((click.result as Loose).redirectUrl).toBe("https://alumni.nit.ac.id/events/open-house");
    const rows =
      await db.sql`SELECT action FROM audit_logs WHERE resource_type = 'newsletter' AND resource_id = ${id} AND action IN ('newsletter.open', 'newsletter.click') ORDER BY action`;
    expect(rows.map((r: Record<string, unknown>) => r.action)).toEqual([
      "newsletter.click",
      "newsletter.open",
    ]);
    await db.close();
  });
});
