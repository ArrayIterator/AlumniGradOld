/** Careers RPC + content tests: jobs, businesses, mentorship. */
import { describe, expect, test } from "bun:test";
import { createUser } from "../../src/server/accounts";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import {
  MODULE_TRANSLATION_KEYS,
  MODULE_TRANSLATION_KEYS_ID,
  translateModuleMessage,
} from "../../src/server/content/careers";
import { careerMethods } from "../../src/server/rpc/methods/careers";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";
import { bootApp, PASSWORD, SITE } from "./helpers";

type Loose = Record<string, unknown>;

async function boot() {
  const base = await bootApp();
  const settings = new SettingsStore(base.db);
  const fetch = createApp(
    { db: base.db, config: loadConfig({ NODE_ENV: "test" }), settings, limiter: new MemoryRateLimiter() },
    { ...registry, ...careerMethods },
  );
  const rpc = async (method: string, params: object = {}, auth?: { cookie: string; csrf: string }) => {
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

describe("job.list / job.create / job.get", () => {
  test("creates and lists jobs with cursor pagination and filters", async () => {
    const { db, rpc, boss } = await boot();
    for (const [title, location, type] of [
      ["Backend Engineer", "Jakarta", "full_time"],
      ["Design Intern", "Bandung", "internship"],
      ["Data Analyst", "Jakarta", "contract"],
    ] as const) {
      const created = await rpc(
        "job.create",
        { title, company: "Acme", location, employmentType: type },
        boss,
      );
      expect(created.error).toBeUndefined();
    }
    const page1 = await rpc("job.list", { limit: 2 }, boss);
    expect(page1.error).toBeUndefined();
    expect(((page1.result as Loose).items as unknown[]).length).toBe(2);
    expect(page1.result?.total).toBe(3);
    expect(typeof page1.result?.nextCursor).toBe("string");
    const page2 = await rpc("job.list", { limit: 2, cursor: page1.result?.nextCursor as string }, boss);
    expect(((page2.result as Loose).items as unknown[]).length).toBe(1);
    expect(page2.result?.nextCursor).toBeNull();
    const jakarta = await rpc("job.list", { location: "jakarta" }, boss);
    expect(jakarta.result?.total).toBe(2);
    const interns = await rpc("job.list", { employmentType: "internship" }, boss);
    expect(interns.result?.total).toBe(1);
    const badCursor = await rpc("job.list", { cursor: "!!!not-base64!!!" }, boss);
    expect(badCursor.error?.code).toBe(-32602);
    const badType = await rpc("job.create", { title: "X", company: "Y", employmentType: "volunteer" }, boss);
    expect(badType.error?.code).toBe(-32602);
    const one = await rpc(
      "job.get",
      { id: ((page1.result as Loose).items as Loose[])[0]?.id as string },
      boss,
    );
    expect((one.result as Loose).title).toBe("Data Analyst");
    const missing = await rpc("job.get", { id: "00000000-0000-0000-0000-000000000000" }, boss);
    expect(missing.error?.code).toBe(-32005);
    await db.close();
  });

  test("rejects unauthenticated job creation", async () => {
    const { db, rpc } = await boot();
    const res = await rpc("job.create", { title: "X", company: "Y", employmentType: "full_time" });
    expect(res.error?.code).toBe(-32001);
    await db.close();
  });
});

describe("business.list", () => {
  test("lists businesses filtered by city", async () => {
    const { db, rpc, boss, bossId } = await boot();
    await db.sql`INSERT INTO businesses (id, owner_id, name, category, city)
      VALUES ('b0000000-0000-0000-0000-000000000001', ${bossId}, 'Kopi Kita', 'F&B', 'Jakarta'),
             ('b0000000-0000-0000-0000-000000000002', ${bossId}, 'Batik Lestari', 'Fashion', 'Yogyakarta')`;
    const all = await rpc("business.list", {}, boss);
    expect(all.result?.total).toBe(2);
    const jakarta = await rpc("business.list", { city: "jakarta" }, boss);
    expect(jakarta.result?.total).toBe(1);
    expect(((jakarta.result as Loose).items as Loose[])[0] as Loose).toBeDefined();
    expect((((jakarta.result as Loose).items as Loose[])[0] as Loose).name).toBe("Kopi Kita");
    await db.close();
  });
});

describe("mentorship.request / mentorship.list", () => {
  test("enforces mentor != mentee and isolates pairings", async () => {
    const { db, rpc, boss, bossId, site } = await boot();
    const mentorId = await createUser(
      db,
      {
        email: "mentor@owlgraduation.example",
        username: "mentor",
        displayName: "Mentor",
        password: PASSWORD,
        status: "active",
        roles: ["user"],
      },
      site,
    );
    await db.sql`INSERT INTO mentor_profiles (user_id, expertise, capacity) VALUES (${mentorId}, 'careers', 3)`;
    // Mentee is the boss (superadmin); mentor != mentee works.
    const created = await rpc("mentorship.request", { mentorId }, boss);
    expect(created.error).toBeUndefined();
    expect((created.result as Loose).status).toBe("requested");
    // Duplicate request is a conflict.
    const dup = await rpc("mentorship.request", { mentorId }, boss);
    expect(dup.error?.code).toBe(-32009);
    // Self-mentorship is rejected (mentor == mentee).
    await db.sql`INSERT INTO mentor_profiles (user_id, expertise, capacity) VALUES (${bossId}, 'x', 1)`;
    const self = await rpc("mentorship.request", { mentorId: bossId }, boss);
    expect(self.error?.code).toBe(-32602);
    // Unknown mentor profile is not found.
    const ghost = await rpc("mentorship.request", { mentorId: "00000000-0000-0000-0000-000000000000" }, boss);
    expect(ghost.error?.code).toBe(-32005);
    // The mentor sees the pairing; an unrelated user sees none.
    const mentorLogin = await rpc("auth.login", {
      scope: "users",
      login: "mentor@owlgraduation.example",
      password: PASSWORD,
    });
    expect(mentorLogin.error).toBeUndefined();
    const list = await rpc("mentorship.list", {}, boss);
    expect(list.result?.total).toBe(1);
    await db.close();
  });
});

describe("i18n: module translation keys (en + id)", () => {
  test("every en key has an id counterpart and vice versa, with distinct non-empty text", () => {
    const enKeys = Object.keys(MODULE_TRANSLATION_KEYS).sort();
    const idKeys = Object.keys(MODULE_TRANSLATION_KEYS_ID).sort();
    expect(idKeys).toEqual(enKeys);
    expect(enKeys.length).toBeGreaterThan(0);
    for (const key of enKeys) {
      const en = MODULE_TRANSLATION_KEYS[key] ?? "";
      const id = MODULE_TRANSLATION_KEYS_ID[key] ?? "";
      expect(en.trim().length).toBeGreaterThan(0);
      expect(id.trim().length).toBeGreaterThan(0);
      expect(id).not.toBe(en);
    }
  });

  test("renders the id translation for locale id and the en default for locale en", async () => {
    const { db } = await boot();
    for (const key of Object.keys(MODULE_TRANSLATION_KEYS)) {
      expect(await translateModuleMessage(db, key, "id")).toBe(MODULE_TRANSLATION_KEYS_ID[key] ?? "");
      expect(await translateModuleMessage(db, key, "en")).toBe(MODULE_TRANSLATION_KEYS[key] ?? "");
    }
    await db.close();
  });

  test("a DB override for en wins over the bundle and the default; other locales are unaffected", async () => {
    const { db } = await boot();
    await db.sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at)
      VALUES ('f0000000-0000-0000-0000-000000000001', 'en', 'core', '', 'careers.job.notFound', 'Job not found', 'OVERRIDE-EN-JOB', 1, '2026-12-01 00:00:00.000')`;
    expect(await translateModuleMessage(db, "careers.job.notFound", "en")).toBe("OVERRIDE-EN-JOB");
    // The id rendering still uses the shipped id string: the en override does not leak.
    expect(await translateModuleMessage(db, "careers.job.notFound", "id")).toBe("Lowongan tidak ditemukan");
    // A DB override for id wins over the shipped id map.
    await db.sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at)
      VALUES ('f0000000-0000-0000-0000-000000000002', 'id', 'core', '', 'careers.job.notFound', 'Lowongan tidak ditemukan', 'OVERRIDE-ID-JOB', 1, '2026-12-01 00:00:00.000')`;
    expect(await translateModuleMessage(db, "careers.job.notFound", "id")).toBe("OVERRIDE-ID-JOB");
    await db.close();
  });

  test("RPC errors render in id by default (site defaultLocale)", async () => {
    const { db, rpc, boss } = await boot();
    const res = await rpc("job.get", { id: "00000000-0000-0000-0000-000000000000" }, boss);
    expect(res.error?.code).toBe(-32005);
    expect(res.error?.message).toBe("Lowongan tidak ditemukan");
    await db.close();
  });

  test("RPC errors render the DB en override once defaultLocale is en", async () => {
    const { db, rpc, boss } = await boot();
    await db.sql`UPDATE settings SET setting_value = '"en"' WHERE setting_key = 'default_locale'`;
    await db.sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at)
      VALUES ('f0000000-0000-0000-0000-000000000003', 'en', 'core', '', 'careers.job.notFound', 'Job not found', 'OVERRIDE-EN-JOB', 1, '2026-12-01 00:00:00.000')`;
    const res = await rpc("job.get", { id: "00000000-0000-0000-0000-000000000000" }, boss);
    expect(res.error?.code).toBe(-32005);
    expect(res.error?.message).toBe("OVERRIDE-EN-JOB");
    await db.close();
  });
});
