/**
 * Events RPC tests: catalogue, member registration, capacity, HMAC-signed QR
 * check-in (forged / revoked / duplicate), public verification, cursor
 * pagination, module gating, grants — plus i18n coverage (every key has an
 * `id` counterpart), `id` rendering and `en` DB-override-wins + reset.
 *
 * The harness calls `dispatch()` directly with this module's method table merged
 * over the app registry (the integrator wires it into `registry.ts` later).
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { createMember, createUser } from "../../src/server/accounts";
import { createSession } from "../../src/server/auth/sessions";
import { loadConfig } from "../../src/server/config";
import { CURSOR_STRINGS, CURSOR_STRINGS_ID, resetTranslation } from "../../src/server/content/forum";
import { type Db, newId, openDatabase, toDbTime } from "../../src/server/db";
import { migrate } from "../../src/server/db/migrate";
import { seed } from "../../src/server/db/seed";
import { dispatch, RPC_ERRORS, type RpcRegistry } from "../../src/server/rpc/core";
import { EVENT_STRINGS, EVENT_STRINGS_ID, eventMethods } from "../../src/server/rpc/methods/events";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";

// biome-ignore lint/suspicious/noExplicitAny: assertions drill into arbitrary result shapes.
type Loose = any;
type RpcBody = { result?: Loose; error?: { code: number; message: string; data?: Loose } };
type Auth = { cookie: string; csrf: string };

const PASSWORD = "correct horse battery";
const SITE_URL = "https://alumni.nit.ac.id";

let db: Db;
let settings: SettingsStore;
let merged: RpcRegistry;
let site: Awaited<ReturnType<SettingsStore["get"]>>;
let admin: Auth;
let plainUser: Auth;
let memberA: Auth;
let memberB: Auth;
let call: (method: string, params?: object, auth?: Auth) => Promise<RpcBody>;
let eventId: string;
let tierId: string;

async function insertEvent(
  slug: string,
  startsAt: string,
  capacity = 100,
  status = "published",
): Promise<string> {
  const id = newId();
  await db.sql`INSERT INTO events (id, slug, title, summary, starts_at, ends_at, venue, address,
      latitude, longitude, audience, capacity, status, cover_media_id, auto_certificate, created_at)
    VALUES (${id}, ${slug}, ${slug}, NULL, ${toDbTime(new Date(startsAt))},
    ${toDbTime(new Date(new Date(startsAt).getTime() + 2 * 60 * 60 * 1000))}, 'Hall', NULL,
    NULL, NULL, 'public', ${capacity}, ${status}, NULL, 0, ${toDbTime(new Date())})`;
  return id;
}

beforeAll(async () => {
  db = await openDatabase(":memory:");
  await migrate(db);
  await seed(db);
  settings = new SettingsStore(db);
  const config = loadConfig({ NODE_ENV: "test" });
  site = await settings.get();
  merged = { ...registry, ...eventMethods };
  const limiter = new MemoryRateLimiter();
  call = async (method: string, params: object = {}, auth?: Auth): Promise<RpcBody> => {
    const req = new Request(`${SITE_URL}/api/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(auth ? { cookie: auth.cookie, "x-csrf-token": auth.csrf } : {}),
      },
    });
    return (await dispatch(
      merged,
      { jsonrpc: "2.0", id: 1, method, params },
      { db, config, settings, limiter, req, ip: "127.0.0.1", correlationId: "test", site, cookies: [] },
    )) as RpcBody;
  };
  const asUser = async (username: string, roles: string[]): Promise<Auth> => {
    const id = await createUser(
      db,
      {
        email: `${username}@nit.ac.id`,
        username,
        displayName: username,
        password: PASSWORD,
        status: "active",
        roles,
      },
      site,
    );
    const { token, session } = await createSession(db, "users", id, {
      ip: "127.0.0.1",
      userAgent: "test",
    });
    return { cookie: `ag_user=${token}`, csrf: session.csrfToken };
  };
  const asMember = async (email: string): Promise<Auth> => {
    const id = await createMember(
      db,
      { email, displayName: "Member", organization: null, password: PASSWORD, status: "active" },
      site,
    );
    const { token, session } = await createSession(db, "members", id, {
      ip: "127.0.0.1",
      userAgent: "test",
    });
    return { cookie: `ag_member=${token}`, csrf: session.csrfToken };
  };
  admin = await asUser("root", ["superadmin"]);
  plainUser = await asUser("plain", ["user"]);
  memberA = await asMember("a@member.test");
  memberB = await asMember("b@member.test");
  eventId = await insertEvent("reunion-2026", "2026-12-15T01:00:00.000Z", 2);
  tierId = newId();
  await db.sql`INSERT INTO ticket_tiers (id, event_id, name, price, quantity)
    VALUES (${tierId}, ${eventId}, 'General', 0, 1)`;
});

describe("events catalogue and registration", () => {
  test("lists published events and returns tiers with remaining seats", async () => {
    const list = await call("event.list", {});
    expect(list.error).toBeUndefined();
    expect(list.result.items.map((e: Loose) => e.slug)).toContain("reunion-2026");
    const got = await call("event.get", { slug: "reunion-2026" });
    expect(got.error).toBeUndefined();
    expect(got.result.capacity).toBe(2);
    expect(got.result.tiers).toHaveLength(1);
    expect(got.result.tiers[0].remaining).toBe(1);
    expect((await call("event.get", { slug: "no-such-event" })).error?.code).toBe(RPC_ERRORS.notFound);
  });

  test("registers a member, then rejects duplicates and a full event", async () => {
    const reg = await call("event.register", { eventId, tierId }, memberA);
    expect(reg.error).toBeUndefined();
    expect(reg.result.qr.code).toMatch(/^[0-9a-f]{32}$/);
    expect(reg.result.qr.sig).toMatch(/^[0-9a-f]{64}$/);
    expect(reg.result.status).toBe("valid");
    const dup = await call("event.register", { eventId }, memberA);
    expect(dup.error?.code).toBe(RPC_ERRORS.conflict);
    const soldOutTier = await call("event.register", { eventId, tierId }, memberB);
    expect(soldOutTier.error?.code).toBe(RPC_ERRORS.conflict);
    const second = await call("event.register", { eventId }, memberB);
    expect(second.error).toBeUndefined();
    const memberC = await (async () => {
      const id = await createMember(
        db,
        {
          email: "c@member.test",
          displayName: "C",
          organization: null,
          password: PASSWORD,
          status: "active",
        },
        site,
      );
      const { token, session } = await createSession(db, "members", id, {
        ip: "127.0.0.1",
        userAgent: "test",
      });
      return { cookie: `ag_member=${token}`, csrf: session.csrfToken };
    })();
    expect((await call("event.register", { eventId }, memberC)).error?.code).toBe(RPC_ERRORS.conflict);
  });

  test("paginates the public list by cursor without overlap", async () => {
    await insertEvent("expo-a", "2026-12-10T01:00:00.000Z");
    await insertEvent("expo-b", "2026-12-11T01:00:00.000Z");
    await insertEvent("expo-c", "2026-12-12T01:00:00.000Z");
    const page1 = await call("event.list", { limit: 2 });
    expect(page1.error).toBeUndefined();
    expect(page1.result.items).toHaveLength(2);
    expect(page1.result.items[0].slug).toBe("expo-a");
    expect(page1.result.nextCursor).toBeString();
    const page2 = await call("event.list", { limit: 2, cursor: page1.result.nextCursor });
    expect(page2.error).toBeUndefined();
    const ids = [...page1.result.items, ...page2.result.items].map((e: Loose) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(page2.result.nextCursor).toBeNull();
  });

  test("denies registration without a member session and check-in without the grant", async () => {
    expect((await call("event.register", { eventId })).error?.code).toBe(RPC_ERRORS.unauthenticated);
    expect((await call("event.register", { eventId }, plainUser)).error?.code).toBe(
      RPC_ERRORS.unauthenticated,
    );
    const reg = await call("event.get", { slug: "reunion-2026" });
    expect(reg.error).toBeUndefined();
  });

  test("returns moduleDisabled while the events module is off", async () => {
    await settings.setModule("events", false);
    try {
      expect((await call("event.list", {})).error?.code).toBe(RPC_ERRORS.moduleDisabled);
    } finally {
      await settings.setModule("events", true);
    }
    expect((await call("event.list", {})).error).toBeUndefined();
  });
});

describe("event tickets: HMAC check-in and verification", () => {
  test("checks in a valid ticket once, then reports it as already checked in", async () => {
    const freshEvent = await insertEvent("workshop-2026", "2026-12-18T01:00:00.000Z", 10);
    const reg = await call("event.register", { eventId: freshEvent }, memberA);
    expect(reg.error).toBeUndefined();
    const { code, sig } = reg.result.qr;
    const verifyBefore = await call("event.verify", { code, sig });
    expect(verifyBefore.result).toMatchObject({ valid: true, status: "valid" });
    const checkin = await call("event.checkin", { code, sig }, admin);
    expect(checkin.error).toBeUndefined();
    expect(checkin.result.status).toBe("checked_in");
    expect((await call("event.checkin", { code, sig }, admin)).error?.code).toBe(RPC_ERRORS.conflict);
    const verifyAfter = await call("event.verify", { code, sig });
    expect(verifyAfter.result).toMatchObject({ valid: false, reason: "already_checked_in" });
  });

  test("rejects forged signatures, unknown codes and revoked tickets", async () => {
    const freshEvent = await insertEvent("seminar-2026", "2026-12-19T01:00:00.000Z", 10);
    const reg = await call("event.register", { eventId: freshEvent }, memberB);
    const { code, sig } = reg.result.qr;
    const forged = `0${sig.slice(1)}` === sig ? `1${sig.slice(1)}` : `0${sig.slice(1)}`;
    expect((await call("event.checkin", { code, sig: forged }, admin)).error?.code).toBe(
      RPC_ERRORS.forbidden,
    );
    expect((await call("event.verify", { code, sig: forged })).result).toMatchObject({
      valid: false,
      reason: "bad_signature",
    });
    expect((await call("event.checkin", { code: "0".repeat(32), sig }, admin)).error?.code).toBe(
      RPC_ERRORS.notFound,
    );
    expect((await call("event.verify", { code: "0".repeat(32), sig })).result).toMatchObject({
      valid: false,
      reason: "not_found",
    });
    await db.sql`UPDATE tickets SET status = 'revoked' WHERE code = ${code}`;
    expect((await call("event.checkin", { code, sig }, admin)).error?.code).toBe(RPC_ERRORS.conflict);
    expect((await call("event.verify", { code, sig })).result).toMatchObject({
      valid: false,
      reason: "revoked",
    });
  });

  test("denies check-in without event:checkin", async () => {
    const res = await call("event.checkin", { code: "a".repeat(32), sig: "b".repeat(64) }, plainUser);
    expect(res.error?.code).toBe(RPC_ERRORS.forbidden);
  });
});

describe("events i18n", () => {
  test("every event and cursor key has an Indonesian counterpart", () => {
    for (const key of Object.values(EVENT_STRINGS)) {
      expect(EVENT_STRINGS_ID[key]).toBeString();
      expect(EVENT_STRINGS_ID[key]?.length).toBeGreaterThan(0);
      expect(EVENT_STRINGS_ID[key]).not.toBe(key);
    }
    for (const key of Object.values(CURSOR_STRINGS)) {
      expect(CURSOR_STRINGS_ID[key]).toBeString();
      expect(CURSOR_STRINGS_ID[key]?.length).toBeGreaterThan(0);
      expect(CURSOR_STRINGS_ID[key]).not.toBe(key);
    }
  });

  test("renders the not-found message in Indonesian with locale id", async () => {
    const res = await call("event.register", { eventId: newId(), locale: "id" }, memberA);
    expect(res.error?.code).toBe(RPC_ERRORS.notFound);
    expect(res.error?.message).toBe(EVENT_STRINGS_ID[EVENT_STRINGS.eventNotFound]);
  });

  test("an en DB override beats the bundle, and reset restores the default", async () => {
    const override = "Custom: no such event.";
    await db.sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at)
      VALUES (${newId()}, 'en', 'events', '', ${EVENT_STRINGS.eventNotFound}, ${EVENT_STRINGS.eventNotFound}, ${override}, 1, ${toDbTime(new Date())})`;
    const bogus = { eventId: newId(), locale: "en" };
    expect((await call("event.register", bogus, memberA)).error?.message).toBe(override);
    expect(
      await resetTranslation(db, { locale: "en", domain: "events", sourceKey: EVENT_STRINGS.eventNotFound }),
    ).toBe(true);
    expect((await call("event.register", bogus, memberA)).error?.message).toBe(EVENT_STRINGS.eventNotFound);
  });
});
