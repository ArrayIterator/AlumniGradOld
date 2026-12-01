import { beforeAll, describe, expect, test } from "bun:test";
import { createMember } from "../../src/server/accounts";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import { resetModuleTranslation } from "../../src/server/content/i18n";
import { newId, toDbTime } from "../../src/server/db";
import { RPC_ERRORS } from "../../src/server/rpc/core";
import { certificateMethods } from "../../src/server/rpc/methods/certificates";
import { commerceMethods } from "../../src/server/rpc/methods/commerce";
import { supportMethods } from "../../src/server/rpc/methods/support";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";
import { freshDb, PASSWORD } from "./helpers";

const SITE = "https://alumni.owlgraduation.example";

type Loose = Record<string, unknown>;
type Auth = { cookie: string; csrf: string };

/** Boots the app with the E2 registries merged in (registry.ts wiring is the integrator's step). */
async function bootE2() {
  const db = await freshDb();
  const settings = new SettingsStore(db);
  const config = loadConfig({ NODE_ENV: "test" });
  const fetch = createApp(
    { db, config, settings, limiter: new MemoryRateLimiter() },
    { ...registry, ...certificateMethods, ...supportMethods, ...commerceMethods },
  );
  const site = await settings.get();
  const rpc = async (method: string, params: object = {}, auth?: Auth) => {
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
    return { res, body: (await res.json()) as { result?: Loose; error?: { code: number; message: string } } };
  };
  const login = async (scope: "users" | "members", loginName: string): Promise<Auth> => {
    const { res, body } = await rpc("auth.login", { scope, login: loginName, password: PASSWORD });
    return {
      cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "",
      csrf: body.result?.csrfToken as string,
    };
  };
  const userId = async (username: string, roles: string[]) => {
    const { createUser } = await import("../../src/server/accounts");
    return createUser(
      db,
      {
        email: `${username}@owlgraduation.example`,
        username,
        displayName: username,
        password: PASSWORD,
        status: "active",
        roles,
      },
      site,
    );
  };
  return { db, settings, config, fetch, rpc, login, userId, site };
}

let app: Awaited<ReturnType<typeof bootE2>>;
let admin: Auth;
let agent: Auth;
let memberA: Auth;
let memberB: Auth;
let agentId = "";
const CAT_EVENTS = newId();
const CAT_BILLING = newId();

beforeAll(async () => {
  app = await bootE2();
  await app.userId("root", ["superadmin"]);
  agentId = await app.userId("agent", ["admin"]);
  await createMember(
    app.db,
    {
      email: "alice@acme.test",
      displayName: "Alice",
      organization: "Acme",
      password: PASSWORD,
      status: "active",
    },
    app.site,
  );
  await createMember(
    app.db,
    {
      email: "bob@acme.test",
      displayName: "Bob",
      organization: "Acme",
      password: PASSWORD,
      status: "active",
    },
    app.site,
  );
  admin = await app.login("users", "root");
  agent = await app.login("users", "agent");
  memberA = await app.login("members", "alice@acme.test");
  memberB = await app.login("members", "bob@acme.test");
  await app.db
    .sql`INSERT INTO support_categories (id, name, sla_hours) VALUES (${CAT_EVENTS}, 'Events & Tickets', 8)`;
  await app.db
    .sql`INSERT INTO support_categories (id, name, sla_hours) VALUES (${CAT_BILLING}, 'Billing & Invoices', 24)`;
});

async function createAsMember(auth: Auth, params: object) {
  const { body } = await app.rpc("support.create", params, auth);
  expect(body.error).toBeUndefined();
  return body.result as Loose;
}

describe("support", () => {
  test("member creates a ticket with the category SLA deadline", async () => {
    const ticket = await createAsMember(memberA, {
      subject: "QR ticket not showing",
      categoryId: CAT_EVENTS,
      priority: "high",
      body: "Hi team, my QR ticket is missing.",
    });
    expect(ticket.ticketNumber as string).toMatch(/^SUP-\d{4}$/);
    expect(ticket.status).toBe("open");
    expect(ticket.priority).toBe("high");
    const slaMs = Date.parse(ticket.slaDueAt as string) - Date.parse(ticket.createdAt as string);
    expect(Math.abs(slaMs - 8 * 3_600_000)).toBeLessThan(2000);
  });

  test("urgent billing ticket gets the 24h SLA", async () => {
    const ticket = await createAsMember(memberA, {
      subject: "Invoice wrong",
      categoryId: CAT_BILLING,
      priority: "urgent",
      body: "Wrong company name on my invoice.",
    });
    const slaMs = Date.parse(ticket.slaDueAt as string) - Date.parse(ticket.createdAt as string);
    expect(Math.abs(slaMs - 24 * 3_600_000)).toBeLessThan(2000);
  });

  test("members only see their own tickets (list, thread, reply)", async () => {
    const mine = await app.rpc("support.list", {}, memberA);
    expect((mine.body.result as Loose).total as number).toBeGreaterThanOrEqual(2);
    const others = await app.rpc("support.list", {}, memberB);
    expect((others.body.result as Loose).total).toBe(0);

    const ticketId = ((mine.body.result as Loose).items as Loose[])[0]?.id as string;
    const forbiddenThread = await app.rpc("support.getThread", { ticketId }, memberB);
    expect(forbiddenThread.body.error?.code).toBe(RPC_ERRORS.forbidden);
    const forbiddenReply = await app.rpc("support.reply", { ticketId, body: "hello" }, memberB);
    expect(forbiddenReply.body.error?.code).toBe(RPC_ERRORS.forbidden);
    const ownThread = await app.rpc("support.getThread", { ticketId }, memberA);
    expect(ownThread.body.error).toBeUndefined();
  });

  test("internal notes are hidden from members but visible to staff", async () => {
    const ticket = await createAsMember(memberA, {
      subject: "Passkey problem",
      categoryId: CAT_EVENTS,
      body: "Cannot enable passkey.",
    });
    const reply = await app.rpc(
      "support.reply",
      { ticketId: ticket.id as string, body: "Internal: waiting on finance.", internal: true },
      admin,
    );
    expect(reply.body.error).toBeUndefined();
    expect((reply.body.result as Loose).isInternal).toBe(true);

    const asMember = await app.rpc("support.getThread", { ticketId: ticket.id as string }, memberA);
    const memberMessages = ((asMember.body.result as Loose).messages as Loose[]).map((m) => m.body as string);
    expect(memberMessages).not.toContain("Internal: waiting on finance.");
    const asStaff = await app.rpc("support.getThread", { ticketId: ticket.id as string }, admin);
    const staffMessages = ((asStaff.body.result as Loose).messages as Loose[]).map((m) => m.body as string);
    expect(staffMessages).toContain("Internal: waiting on finance.");

    const memberInternal = await app.rpc(
      "support.reply",
      { ticketId: ticket.id as string, body: "Trying to be internal.", internal: true },
      memberA,
    );
    expect(memberInternal.body.error?.code).toBe(RPC_ERRORS.forbidden);
  });

  test("assign and setStatus are staff-only; a reply reopens a resolved ticket", async () => {
    const ticket = await createAsMember(memberA, {
      subject: "Hoodie exchange",
      categoryId: CAT_EVENTS,
      body: "Wrong size.",
    });
    const denied = await app.rpc(
      "support.assign",
      { ticketId: ticket.id as string, assigneeId: agentId },
      memberA,
    );
    expect(denied.body.error?.code).toBe(RPC_ERRORS.unauthenticated);
    const assigned = await app.rpc(
      "support.assign",
      { ticketId: ticket.id as string, assigneeId: agentId },
      admin,
    );
    expect((assigned.body.result as Loose).assigneeId).toBe(agentId);
    const badAssignee = await app.rpc(
      "support.assign",
      { ticketId: ticket.id as string, assigneeId: newId() },
      admin,
    );
    expect(badAssignee.body.error?.code).toBe(RPC_ERRORS.notFound);

    const resolved = await app.rpc(
      "support.setStatus",
      { ticketId: ticket.id as string, status: "resolved" },
      agent,
    );
    expect((resolved.body.result as Loose).status).toBe("resolved");
    await app.rpc("support.reply", { ticketId: ticket.id as string, body: "Still broken." }, memberA);
    const thread = await app.rpc("support.getThread", { ticketId: ticket.id as string }, admin);
    expect(((thread.body.result as Loose).ticket as Loose).status).toBe("open");
  });

  test("staff queue filter shows only unassigned open tickets", async () => {
    const queue = await app.rpc("support.list", { queueOnly: true }, admin);
    const items = (queue.body.result as Loose).items as Loose[];
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.assigneeId).toBeNull();
      expect(["resolved", "closed"]).not.toContain(item.status as string);
    }
  });

  test("optional links are validated to exist", async () => {
    const badEvent = await app.rpc(
      "support.create",
      { subject: "x", categoryId: CAT_EVENTS, body: "x", eventId: newId() },
      memberA,
    );
    expect(badEvent.body.error?.code).toBe(RPC_ERRORS.notFound);
    const badCategory = await app.rpc(
      "support.create",
      { subject: "x", categoryId: newId(), body: "x" },
      memberA,
    );
    expect(badCategory.body.error?.code).toBe(RPC_ERRORS.notFound);
    // The member renders in `id` (preferred_locale default), so the message is Indonesian.
    expect(badCategory.body.error?.message).toBe("Kategori dukungan tidak ditemukan");
  });

  test("en override wins, then per-field reset restores the default", async () => {
    // The member renders in `en` for this test, so the `en` row applies.
    await app.db.sql`UPDATE members SET preferred_locale = 'en' WHERE email = 'alice@acme.test'`;
    await app.db
      .sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at)
      VALUES (${newId()}, 'en', 'core', '', 'Support category not found', 'Support category not found', 'CUSTOM EN OVERRIDE', 1, ${toDbTime(new Date())})`;
    const overridden = await app.rpc(
      "support.create",
      { subject: "x", categoryId: newId(), body: "x" },
      memberA,
    );
    expect(overridden.body.error?.message).toBe("CUSTOM EN OVERRIDE");
    expect(
      await resetModuleTranslation(app.db, {
        locale: "en",
        domain: "support",
        sourceKey: "Support category not found",
      }),
    ).toBe(true);
    const reset = await app.rpc("support.create", { subject: "x", categoryId: newId(), body: "x" }, memberA);
    expect(reset.body.error?.message).toBe("Support category not found");
    expect(
      await resetModuleTranslation(app.db, {
        locale: "en",
        domain: "support",
        sourceKey: "Support category not found",
      }),
    ).toBe(false);
  });

  test("anonymous callers are rejected", async () => {
    const { body } = await app.rpc("support.list", {});
    expect(body.error?.code).toBe(RPC_ERRORS.unauthenticated);
  });
});
