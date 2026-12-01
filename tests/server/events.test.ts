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
import {
  EVENT_STRINGS,
  EVENT_STRINGS_ID,
  eventMethods,
  signTicketCode,
  tryInsertTicket,
} from "../../src/server/rpc/methods/events";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";

// biome-ignore lint/suspicious/noExplicitAny: assertions drill into arbitrary result shapes.
type Loose = any;
type RpcBody = { result?: Loose; error?: { code: number; message: string; data?: Loose } };
type Auth = { cookie: string; csrf: string };

const PASSWORD = "correct horse battery";
const SITE_URL = "https://alumni.owlgraduation.example";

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
  audience = "public",
): Promise<string> {
  const id = newId();
  await db.sql`INSERT INTO events (id, slug, title, summary, starts_at, ends_at, venue, address,
      latitude, longitude, audience, capacity, status, cover_media_id, auto_certificate, created_at)
    VALUES (${id}, ${slug}, ${slug}, NULL, ${toDbTime(new Date(startsAt))},
    ${toDbTime(new Date(new Date(startsAt).getTime() + 2 * 60 * 60 * 1000))}, 'Hall', NULL,
    NULL, NULL, ${audience}, ${capacity}, ${status}, NULL, 0, ${toDbTime(new Date())})`;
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
        email: `${username}@owlgraduation.example`,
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

  test("denies registration without any session", async () => {
    expect((await call("event.register", { eventId })).error?.code).toBe(RPC_ERRORS.unauthenticated);
    // A users session is accepted too (dual-scope); covered in the suite below.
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

describe("event.register dual-scope (users + members)", () => {
  /** Creates a verified-alumni users session (`users.is_verified_alumni = 1`). */
  const asVerifiedAlumni = async (username: string): Promise<Auth> => {
    const id = await createUser(
      db,
      {
        email: `${username}@owlgraduation.example`,
        username,
        displayName: username,
        password: PASSWORD,
        status: "active",
        roles: ["user"],
      },
      site,
    );
    await db.sql`UPDATE users SET is_verified_alumni = 1 WHERE id = ${id}`;
    const { token, session } = await createSession(db, "users", id, {
      ip: "127.0.0.1",
      userAgent: "test",
    });
    return { cookie: `ag_user=${token}`, csrf: session.csrfToken };
  };

  /** Dispatches with an explicit cookie header (for the both-cookies case). */
  const callWithCookie = async (method: string, params: object, cookie: string, csrf: string) => {
    const req = new Request(`${SITE_URL}/api/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf },
    });
    return (await dispatch(
      merged,
      { jsonrpc: "2.0", id: 1, method, params },
      {
        db,
        config: loadConfig({ NODE_ENV: "test" }),
        settings,
        limiter: new MemoryRateLimiter(),
        req,
        ip: "127.0.0.1",
        correlationId: "test",
        site,
        cookies: [],
      },
    )) as RpcBody;
  };

  test("registers a user and a member for the same event with distinct XOR owners", async () => {
    const fresh = await insertEvent("dual-2026", "2026-12-20T01:00:00.000Z", 10);
    const userReg = await call("event.register", { eventId: fresh }, plainUser);
    expect(userReg.error).toBeUndefined();
    expect(userReg.result.ownerScope).toBe("users");
    expect(userReg.result.qr.sig).toMatch(/^[0-9a-f]{64}$/);
    const [userTicket] = (await db.sql`SELECT user_id, member_id FROM tickets
      WHERE id = ${userReg.result.ticketId}`) as Record<string, unknown>[];
    expect(userTicket?.user_id).toBeString();
    expect(userTicket?.member_id).toBeNull();
    const memberReg = await call("event.register", { eventId: fresh }, memberA);
    expect(memberReg.error).toBeUndefined();
    expect(memberReg.result.ownerScope).toBe("members");
    const [memberTicket] = (await db.sql`SELECT user_id, member_id FROM tickets
      WHERE id = ${memberReg.result.ticketId}`) as Record<string, unknown>[];
    expect(memberTicket?.user_id).toBeNull();
    expect(memberTicket?.member_id).toBeString();
    // The user's QR ticket verifies and checks in exactly like a member's.
    const verify = await call("event.verify", {
      code: userReg.result.qr.code,
      sig: userReg.result.qr.sig,
    });
    expect(verify.result).toMatchObject({ valid: true, status: "valid" });
  });

  test("rejects unauthenticated registration on a fresh event", async () => {
    const fresh = await insertEvent("dual-open-2026", "2026-12-20T01:00:00.000Z", 10);
    expect((await call("event.register", { eventId: fresh })).error?.code).toBe(RPC_ERRORS.unauthenticated);
  });

  test("rejects duplicate registration per owner, but allows re-registration after revocation", async () => {
    const fresh = await insertEvent("dual-dup-2026", "2026-12-20T01:00:00.000Z", 10);
    const reg = await call("event.register", { eventId: fresh }, plainUser);
    expect(reg.error).toBeUndefined();
    expect((await call("event.register", { eventId: fresh }, plainUser)).error?.code).toBe(
      RPC_ERRORS.conflict,
    );
    await db.sql`UPDATE tickets SET status = 'revoked' WHERE id = ${reg.result.ticketId}`;
    expect((await call("event.register", { eventId: fresh }, plainUser)).error).toBeUndefined();
  });

  test("alumni-only event admits verified alumni only", async () => {
    const fresh = await insertEvent("alumni-2026", "2026-12-21T01:00:00.000Z", 10, "published", "alumni");
    expect((await call("event.register", { eventId: fresh }, memberA)).error?.code).toBe(
      RPC_ERRORS.forbidden,
    );
    expect((await call("event.register", { eventId: fresh }, plainUser)).error?.code).toBe(
      RPC_ERRORS.forbidden,
    );
    const alumnus = await asVerifiedAlumni("alumni1");
    const reg = await call("event.register", { eventId: fresh }, alumnus);
    expect(reg.error).toBeUndefined();
    expect(reg.result.ownerScope).toBe("users");
  });

  test("capacity counts tickets from both scopes", async () => {
    const fresh = await insertEvent("dual-cap-2026", "2026-12-22T01:00:00.000Z", 1);
    expect((await call("event.register", { eventId: fresh }, plainUser)).error).toBeUndefined();
    expect((await call("event.register", { eventId: fresh }, memberA)).error?.code).toBe(RPC_ERRORS.conflict);
  });

  test("a member cannot call users-only methods", async () => {
    expect(
      (await call("event.checkin", { code: "a".repeat(32), sig: "b".repeat(64) }, memberA)).error?.code,
    ).toBe(RPC_ERRORS.unauthenticated);
    expect((await call("user.list", {}, memberA)).error?.code).toBe(RPC_ERRORS.unauthenticated);
  });

  test("both cookies present: the session whose CSRF matches wins, owner is never mixed", async () => {
    const fresh = await insertEvent("dual-both-2026", "2026-12-23T01:00:00.000Z", 10);
    const both = `${plainUser.cookie}; ${memberA.cookie}`;
    const asUser = await callWithCookie("event.register", { eventId: fresh }, both, plainUser.csrf);
    expect(asUser.error).toBeUndefined();
    expect(asUser.result.ownerScope).toBe("users");
    const asMember = await callWithCookie("event.register", { eventId: fresh }, both, memberA.csrf);
    expect(asMember.error).toBeUndefined();
    expect(asMember.result.ownerScope).toBe("members");
    const [rows] = await db.sql`SELECT COUNT(*) AS n FROM tickets
      WHERE event_id = ${fresh} AND status <> 'revoked'`;
    expect(Number((rows as Record<string, unknown>).n)).toBe(2);
  });
});

describe("event.register capacity race (portable atomic guard)", () => {
  /** Creates a fresh active member session. */
  const newMember = async (email: string): Promise<Auth> => {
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

  /** Counts live (non-revoked) tickets for an event. */
  const liveCount = async (id: string): Promise<number> => {
    const [row] = await db.sql`SELECT COUNT(*) AS n FROM tickets
      WHERE event_id = ${id} AND status <> 'revoked'`;
    return Number((row as Record<string, unknown>).n);
  };

  test("capacity 1: two concurrent members yield exactly one ticket", async () => {
    const fresh = await insertEvent("race-cap1-2026", "2026-12-24T01:00:00.000Z", 1);
    const c = await newMember("race-c@member.test");
    const [first, second] = await Promise.all([
      call("event.register", { eventId: fresh }, memberB),
      call("event.register", { eventId: fresh }, c),
    ]);
    expect([first, second].filter((r) => r.error === undefined)).toHaveLength(1);
    const denied = [first, second].filter((r) => r.error?.code === RPC_ERRORS.conflict);
    expect(denied).toHaveLength(1);
    expect(denied[0]?.error?.message).toBe(EVENT_STRINGS_ID[EVENT_STRINGS.eventFull]);
    expect(await liveCount(fresh)).toBe(1);
  });

  test("capacity 3: five concurrent attempts fill exactly three seats", async () => {
    const fresh = await insertEvent("race-cap3-2026", "2026-12-24T01:00:00.000Z", 3);
    const racers = await Promise.all(
      ["r1", "r2", "r3", "r4", "r5"].map((n) => newMember(`race-${n}@member.test`)),
    );
    const results = await Promise.all(racers.map((auth) => call("event.register", { eventId: fresh }, auth)));
    expect(results.filter((r) => r.error === undefined)).toHaveLength(3);
    expect(results.filter((r) => r.error?.code === RPC_ERRORS.conflict)).toHaveLength(2);
    expect(await liveCount(fresh)).toBe(3);
  });

  test("same owner twice concurrently: exactly one ticket, the other is a duplicate", async () => {
    const fresh = await insertEvent("race-dup-2026", "2026-12-24T01:00:00.000Z", 10);
    const [first, second] = await Promise.all([
      call("event.register", { eventId: fresh }, memberB),
      call("event.register", { eventId: fresh }, memberB),
    ]);
    expect([first, second].filter((r) => r.error === undefined)).toHaveLength(1);
    const denied = [first, second].filter((r) => r.error?.code === RPC_ERRORS.conflict);
    expect(denied).toHaveLength(1);
    expect(denied[0]?.error?.message).toBe(EVENT_STRINGS_ID[EVENT_STRINGS.alreadyRegistered]);
    expect(await liveCount(fresh)).toBe(1);
  });

  test("tier quantity 1: two concurrent tier registrations yield one ticket", async () => {
    const fresh = await insertEvent("race-tier-2026", "2026-12-24T01:00:00.000Z", 10);
    const tier = newId();
    await db.sql`INSERT INTO ticket_tiers (id, event_id, name, price, quantity)
      VALUES (${tier}, ${fresh}, 'General', 0, 1)`;
    const c = await newMember("race-tier-c@member.test");
    const [first, second] = await Promise.all([
      call("event.register", { eventId: fresh, tierId: tier }, memberB),
      call("event.register", { eventId: fresh, tierId: tier }, c),
    ]);
    expect([first, second].filter((r) => r.error === undefined)).toHaveLength(1);
    const denied = [first, second].filter((r) => r.error?.code === RPC_ERRORS.conflict);
    expect(denied).toHaveLength(1);
    expect(denied[0]?.error?.message).toBe(EVENT_STRINGS_ID[EVENT_STRINGS.tierSoldOut]);
    expect(await liveCount(fresh)).toBe(1);
  });

  test("a revoked ticket frees its seat for the next registration", async () => {
    const fresh = await insertEvent("race-revoke-2026", "2026-12-24T01:00:00.000Z", 1);
    const reg = await call("event.register", { eventId: fresh }, memberB);
    expect(reg.error).toBeUndefined();
    expect((await call("event.register", { eventId: fresh }, memberA)).error?.code).toBe(RPC_ERRORS.conflict);
    await db.sql`UPDATE tickets SET status = 'revoked' WHERE id = ${reg.result.ticketId}`;
    const c = await newMember("race-revoke-c@member.test");
    expect((await call("event.register", { eventId: fresh }, c)).error).toBeUndefined();
    expect(await liveCount(fresh)).toBe(1);
  });

  test("tryInsertTicket is atomic at the SQL level", async () => {
    const fresh = await insertEvent("race-guard-2026", "2026-12-24T01:00:00.000Z", 1);
    const m1 = await createMember(
      db,
      {
        email: "race-g1@member.test",
        displayName: "G1",
        organization: null,
        password: PASSWORD,
        status: "active",
      },
      site,
    );
    const m2 = await createMember(
      db,
      {
        email: "race-g2@member.test",
        displayName: "G2",
        organization: null,
        password: PASSWORD,
        status: "active",
      },
      site,
    );
    const attempt = (memberId: string) => {
      const code = newId().replaceAll("-", "").slice(0, 32);
      return tryInsertTicket(db, {
        id: newId(),
        code,
        eventId: fresh,
        tierId: null,
        userId: null,
        memberId,
        hmacSignature: signTicketCode("test-secret", code, fresh),
        issuedAt: toDbTime(new Date()),
      });
    };
    const results = await Promise.all([attempt(m1), attempt(m2)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results.filter((r) => !r)).toHaveLength(1);
    expect(await liveCount(fresh)).toBe(1);
    // Sequential: a third owner is refused, and revoking the winner frees the seat.
    const m3 = await createMember(
      db,
      {
        email: "race-g3@member.test",
        displayName: "G3",
        organization: null,
        password: PASSWORD,
        status: "active",
      },
      site,
    );
    expect(await attempt(m3)).toBe(false);
    await db.sql`UPDATE tickets SET status = 'revoked' WHERE event_id = ${fresh}`;
    expect(await attempt(m3)).toBe(true);
    expect(await liveCount(fresh)).toBe(1);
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
