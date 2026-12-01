/**
 * Agenda RPC tests: creation, timezone conversion, recurrence, `.ics` export,
 * keyset pagination, module gating, grants — plus i18n coverage (every key has
 * an `id` counterpart), `id` rendering and `en` DB-override-wins + reset.
 *
 * The harness calls `dispatch()` directly with this module's method table merged
 * over the app registry (the integrator wires it into `registry.ts` later).
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { createUser } from "../../src/server/accounts";
import { createSession } from "../../src/server/auth/sessions";
import { loadConfig } from "../../src/server/config";
import { AGENDA_STRINGS, AGENDA_STRINGS_ID } from "../../src/server/content/agenda";
import { resetTranslation } from "../../src/server/content/forum";
import { type Db, newId, openDatabase, toDbTime } from "../../src/server/db";
import { migrate } from "../../src/server/db/migrate";
import { seed } from "../../src/server/db/seed";
import { dispatch, RPC_ERRORS, type RpcRegistry } from "../../src/server/rpc/core";
import { agendaMethods } from "../../src/server/rpc/methods/agenda";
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
let call: (method: string, params?: object, auth?: Auth) => Promise<RpcBody>;

async function insertAgenda(title: string, startsAt: string, visibility = "public"): Promise<string> {
  const id = newId();
  await db.sql`INSERT INTO agendas (id, title, kind, starts_at, ends_at, location, visibility, rrule)
    VALUES (${id}, ${title}, 'academic', ${toDbTime(new Date(startsAt))},
    ${toDbTime(new Date(new Date(startsAt).getTime() + 60 * 60 * 1000))}, 'Hall', ${visibility}, NULL)`;
  return id;
}

beforeAll(async () => {
  db = await openDatabase(":memory:");
  await migrate(db);
  await seed(db);
  settings = new SettingsStore(db);
  const config = loadConfig({ NODE_ENV: "test" });
  site = await settings.get();
  merged = { ...registry, ...agendaMethods };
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
  admin = await asUser("root", ["superadmin"]);
  plainUser = await asUser("plain", ["user"]);
});

describe("agenda", () => {
  test("creates a recurring entry with ISO duration and Jakarta local times", async () => {
    const res = await call(
      "agenda.create",
      {
        title: "Weekly Seminar",
        kind: "academic",
        startsAt: "2026-12-07T01:00:00.000Z",
        endsAt: "2026-12-07T02:30:00.000Z",
        location: "Auditorium",
        visibility: "public",
        rrule: "RRULE:FREQ=WEEKLY;INTERVAL=1",
      },
      admin,
    );
    expect(res.error).toBeUndefined();
    expect(res.result.duration).toBe("PT1H30M");
    expect(res.result.timezone).toBe("Asia/Jakarta");
    expect(res.result.localStart).toBe("2026-12-07 08:00");
    expect(res.result.localEnd).toBe("2026-12-07 09:30");
    expect(res.result.rrule).toBe("RRULE:FREQ=WEEKLY;INTERVAL=1");
  });

  test("upcoming is public but hides alumni-only entries", async () => {
    await insertAgenda("Public Lecture", "2026-12-20T01:00:00.000Z", "public");
    await insertAgenda("Alumni Briefing", "2026-12-21T01:00:00.000Z", "alumni");
    const res = await call("agenda.upcoming", {});
    expect(res.error).toBeUndefined();
    const titles = res.result.items.map((i: Loose) => i.title);
    expect(titles).toContain("Public Lecture");
    expect(titles).not.toContain("Alumni Briefing");
  });

  test("paginates the panel list by cursor without overlap", async () => {
    await insertAgenda("Day One", "2026-12-10T01:00:00.000Z");
    await insertAgenda("Day Two", "2026-12-11T01:00:00.000Z");
    await insertAgenda("Day Three", "2026-12-12T01:00:00.000Z");
    // Six rows exist by now (seminar + public/alumni + three days): two pages of 3.
    const page1 = await call("agenda.list", { limit: 3 }, admin);
    expect(page1.error).toBeUndefined();
    expect(page1.result.items).toHaveLength(3);
    expect(page1.result.items[0].title).toBe("Alumni Briefing");
    expect(page1.result.nextCursor).toBeString();
    const page2 = await call("agenda.list", { limit: 3, cursor: page1.result.nextCursor }, admin);
    expect(page2.error).toBeUndefined();
    expect(page2.result.items).toHaveLength(3);
    const seen = new Set([
      ...page1.result.items.map((i: Loose) => i.id),
      ...page2.result.items.map((i: Loose) => i.id),
    ]);
    expect(seen.size).toBe(6);
    expect(page2.result.nextCursor).toBeNull();
  });

  test("exports .ics with TZID wall times and the recurrence rule", async () => {
    const res = await call("agenda.ics", { timezone: "Asia/Jakarta" });
    expect(res.error).toBeUndefined();
    expect(res.result.timezone).toBe("Asia/Jakarta");
    expect(res.result.ics).toContain("BEGIN:VCALENDAR");
    expect(res.result.ics).toContain("END:VCALENDAR");
    expect(res.result.ics).toContain("DTSTART;TZID=Asia/Jakarta:20261207T080000");
    expect(res.result.ics).toContain("RRULE:FREQ=WEEKLY;INTERVAL=1");
    expect(res.result.ics).toMatch(/DTSTAMP:\d{8}T\d{6}Z/);
    const ny = await call("agenda.ics", { timezone: "America/New_York" });
    expect(ny.result.ics).toContain("DTSTART;TZID=America/New_York:20261206T200000");
  });

  test("rejects an end before the start and a malformed rrule", async () => {
    const badRange = await call(
      "agenda.create",
      {
        title: "Bad",
        kind: "academic",
        startsAt: "2026-12-07T02:00:00.000Z",
        endsAt: "2026-12-07T01:00:00.000Z",
      },
      admin,
    );
    expect(badRange.error?.code).toBe(RPC_ERRORS.invalidParams);
    const badRrule = await call(
      "agenda.create",
      {
        title: "Bad",
        kind: "academic",
        startsAt: "2026-12-07T01:00:00.000Z",
        endsAt: "2026-12-07T02:00:00.000Z",
        rrule: "every Friday",
      },
      admin,
    );
    expect(badRrule.error?.code).toBe(RPC_ERRORS.invalidParams);
  });

  test("denies create without agenda:create and while the module is off", async () => {
    expect(
      (
        await call(
          "agenda.create",
          {
            title: "Nope",
            kind: "academic",
            startsAt: "2026-12-07T01:00:00.000Z",
            endsAt: "2026-12-07T02:00:00.000Z",
          },
          plainUser,
        )
      ).error?.code,
    ).toBe(RPC_ERRORS.forbidden);
    expect((await call("agenda.create", {}, undefined)).error?.code).toBe(RPC_ERRORS.unauthenticated);
    await settings.setModule("agenda", false);
    try {
      expect((await call("agenda.upcoming", {})).error?.code).toBe(RPC_ERRORS.moduleDisabled);
    } finally {
      await settings.setModule("agenda", true);
    }
  });
});

describe("agenda i18n", () => {
  test("every agenda key has an Indonesian counterpart", () => {
    for (const key of Object.values(AGENDA_STRINGS)) {
      expect(AGENDA_STRINGS_ID[key]).toBeString();
      expect(AGENDA_STRINGS_ID[key]?.length).toBeGreaterThan(0);
      expect(AGENDA_STRINGS_ID[key]).not.toBe(key);
    }
  });

  test("renders the validation message in Indonesian with locale id", async () => {
    const res = await call(
      "agenda.create",
      {
        title: "Bad",
        kind: "academic",
        startsAt: "2026-12-07T02:00:00.000Z",
        endsAt: "2026-12-07T01:00:00.000Z",
        locale: "id",
      },
      admin,
    );
    expect(res.error?.code).toBe(RPC_ERRORS.invalidParams);
    expect(res.error?.message).toBe(AGENDA_STRINGS_ID[AGENDA_STRINGS.endsBeforeStart]);
  });

  test("an en DB override beats the bundle, and reset restores the default", async () => {
    const override = "Custom rrule message.";
    await db.sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at)
      VALUES (${newId()}, 'en', 'agenda', '', ${AGENDA_STRINGS.invalidRrule}, ${AGENDA_STRINGS.invalidRrule}, ${override}, 1, ${toDbTime(new Date())})`;
    const bad = {
      title: "Bad",
      kind: "academic",
      startsAt: "2026-12-07T01:00:00.000Z",
      endsAt: "2026-12-07T02:00:00.000Z",
      rrule: "every Friday",
      locale: "en",
    };
    expect((await call("agenda.create", bad, admin)).error?.message).toBe(override);
    expect(
      await resetTranslation(db, { locale: "en", domain: "agenda", sourceKey: AGENDA_STRINGS.invalidRrule }),
    ).toBe(true);
    expect((await call("agenda.create", bad, admin)).error?.message).toBe(AGENDA_STRINGS.invalidRrule);
  });
});
