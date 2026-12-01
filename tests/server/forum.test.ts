/**
 * Forum RPC tests: categories, threads, keyset pagination, moderation, module
 * gating, grants — plus i18n coverage (every key has an `id` counterpart),
 * `id` rendering and `en` DB-override-wins + reset.
 *
 * The harness calls `dispatch()` directly with this module's method table merged
 * over the app registry (the integrator wires it into `registry.ts` later).
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { createUser } from "../../src/server/accounts";
import { createSession } from "../../src/server/auth/sessions";
import { loadConfig } from "../../src/server/config";
import {
  CURSOR_STRINGS,
  CURSOR_STRINGS_ID,
  FORUM_STRINGS,
  FORUM_STRINGS_ID,
  resetTranslation,
} from "../../src/server/content/forum";
import { type Db, newId, openDatabase, toDbTime } from "../../src/server/db";
import { migrate } from "../../src/server/db/migrate";
import { seed } from "../../src/server/db/seed";
import { dispatch, RPC_ERRORS, type RpcRegistry } from "../../src/server/rpc/core";
import { forumMethods } from "../../src/server/rpc/methods/forum";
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
let categoryId: string;
let threadId: string;

async function boot() {
  db = await openDatabase(":memory:");
  await migrate(db);
  await seed(db);
  settings = new SettingsStore(db);
  const config = loadConfig({ NODE_ENV: "test" });
  site = await settings.get();
  merged = { ...registry, ...forumMethods };
  const limiter = new MemoryRateLimiter();
  const call = async (method: string, params: object = {}, auth?: Auth): Promise<RpcBody> => {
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
  const asUser = async (username: string, roles: string[]): Promise<{ id: string; auth: Auth }> => {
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
    return { id, auth: { cookie: `ag_user=${token}`, csrf: session.csrfToken } };
  };
  return { call, asUser };
}

let call: Awaited<ReturnType<typeof boot>>["call"];

async function insertThread(title: string, activityAt: string): Promise<string> {
  const id = newId();
  await db.sql`INSERT INTO forum_threads (id, category_id, author_id, title, is_pinned, is_locked, last_activity_at)
    VALUES (${id}, ${categoryId}, NULL, ${title}, 0, 0, ${toDbTime(new Date(activityAt))})`;
  return id;
}

beforeAll(async () => {
  const h = await boot();
  call = h.call;
  admin = (await h.asUser("root", ["superadmin"])).auth;
  plainUser = (await h.asUser("plain", ["user"])).auth;
  categoryId = newId();
  await db.sql`INSERT INTO forum_categories (id, name, position) VALUES (${categoryId}, 'General', 1)`;
});

describe("forum categories and threads", () => {
  test("lists categories and creates a thread with its sanitized opening post", async () => {
    const cats = await call("forum.listCategories", {}, admin);
    expect(cats.error).toBeUndefined();
    expect(cats.result.items.map((c: Loose) => c.name)).toContain("General");
    const created = await call(
      "forum.createThread",
      { categoryId, title: "Welcome", body: "<p>Hello</p><script>alert(1)</script>" },
      admin,
    );
    expect(created.error).toBeUndefined();
    threadId = created.result.thread.id as string;
    expect(created.result.post.body).not.toContain("<script");
    const got = await call("forum.getThread", { id: threadId }, admin);
    expect(got.error).toBeUndefined();
    expect(got.result.thread.postCount).toBe(1);
    expect(got.result.posts).toHaveLength(1);
    expect(got.result.posts[0].body).toContain("Hello");
    const reply = await call("forum.createPost", { threadId, body: "<p>Reply</p>" }, admin);
    expect(reply.error).toBeUndefined();
    expect((await call("forum.getThread", { id: threadId }, admin)).result.posts).toHaveLength(2);
  });

  test("paginates threads by cursor without overlap", async () => {
    await insertThread("Old", "2026-12-02T10:00:00.000Z");
    await insertThread("Mid", "2026-12-02T11:00:00.000Z");
    await insertThread("New", "2026-12-02T12:00:00.000Z");
    const page1 = await call("forum.listThreads", { categoryId, limit: 2 }, admin);
    expect(page1.error).toBeUndefined();
    expect(page1.result.items).toHaveLength(2);
    expect(page1.result.items[0].title).toBe("New");
    expect(page1.result.nextCursor).toBeString();
    const page2 = await call(
      "forum.listThreads",
      { categoryId, limit: 2, cursor: page1.result.nextCursor },
      admin,
    );
    expect(page2.error).toBeUndefined();
    const titles1 = page1.result.items.map((t: Loose) => t.title);
    const titles2 = page2.result.items.map((t: Loose) => t.title);
    expect(titles1.filter((t: string) => titles2.includes(t))).toEqual([]);
    expect(page2.result.nextCursor).toBeNull();
  });

  test("rejects a malformed cursor", async () => {
    const res = await call("forum.listThreads", { cursor: "!!!not-a-cursor" }, admin);
    expect(res.error?.code).toBe(RPC_ERRORS.invalidParams);
  });

  test("denies unauthenticated callers and users without forum:read", async () => {
    expect((await call("forum.listCategories", {})).error?.code).toBe(RPC_ERRORS.unauthenticated);
    expect((await call("forum.listCategories", {}, plainUser)).error?.code).toBe(RPC_ERRORS.forbidden);
    expect(
      (await call("forum.createThread", { categoryId, title: "x", body: "y" }, plainUser)).error?.code,
    ).toBe(RPC_ERRORS.forbidden);
  });

  test("returns moduleDisabled while the forum module is off", async () => {
    await settings.setModule("forum", false);
    try {
      expect((await call("forum.listCategories", {}, admin)).error?.code).toBe(RPC_ERRORS.moduleDisabled);
    } finally {
      await settings.setModule("forum", true);
    }
    expect((await call("forum.listCategories", {}, admin)).error).toBeUndefined();
  });

  test("locked threads reject new posts and can be unlocked", async () => {
    expect((await call("forum.lockThread", { id: threadId, locked: true }, admin)).result.locked).toBe(true);
    expect((await call("forum.createPost", { threadId, body: "nope" }, admin)).error?.code).toBe(
      RPC_ERRORS.forbidden,
    );
    expect((await call("forum.lockThread", { id: threadId, locked: false }, admin)).result.locked).toBe(
      false,
    );
    expect((await call("forum.createPost", { threadId, body: "ok again" }, admin)).error).toBeUndefined();
    expect((await call("forum.lockThread", { id: threadId, locked: true }, plainUser)).error?.code).toBe(
      RPC_ERRORS.forbidden,
    );
    await call("forum.lockThread", { id: threadId, locked: false }, admin);
  });
});

describe("forum i18n", () => {
  test("every forum and cursor key has an Indonesian counterpart", () => {
    for (const key of Object.values(FORUM_STRINGS)) {
      expect(FORUM_STRINGS_ID[key]).toBeString();
      expect(FORUM_STRINGS_ID[key]?.length).toBeGreaterThan(0);
      expect(FORUM_STRINGS_ID[key]).not.toBe(key);
    }
    for (const key of Object.values(CURSOR_STRINGS)) {
      expect(CURSOR_STRINGS_ID[key]).toBeString();
      expect(CURSOR_STRINGS_ID[key]?.length).toBeGreaterThan(0);
      expect(CURSOR_STRINGS_ID[key]).not.toBe(key);
    }
  });

  test("renders the locked-thread message in Indonesian with locale id", async () => {
    await call("forum.lockThread", { id: threadId, locked: true }, admin);
    try {
      const res = await call("forum.createPost", { threadId, body: "x", locale: "id" }, admin);
      expect(res.error?.code).toBe(RPC_ERRORS.forbidden);
      expect(res.error?.message).toBe(FORUM_STRINGS_ID[FORUM_STRINGS.threadLocked]);
    } finally {
      await call("forum.lockThread", { id: threadId, locked: false }, admin);
    }
  });

  test("an en DB override beats the bundle, and reset restores the default", async () => {
    const override = "Custom: this thread is locked.";
    await db.sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at)
      VALUES (${newId()}, 'en', 'forum', '', ${FORUM_STRINGS.threadLocked}, ${FORUM_STRINGS.threadLocked}, ${override}, 1, ${toDbTime(new Date())})`;
    await call("forum.lockThread", { id: threadId, locked: true }, admin);
    try {
      const overridden = await call("forum.createPost", { threadId, body: "x", locale: "en" }, admin);
      expect(overridden.error?.message).toBe(override);
      expect(
        await resetTranslation(db, { locale: "en", domain: "forum", sourceKey: FORUM_STRINGS.threadLocked }),
      ).toBe(true);
      const restored = await call("forum.createPost", { threadId, body: "x", locale: "en" }, admin);
      expect(restored.error?.message).toBe(FORUM_STRINGS.threadLocked);
    } finally {
      await call("forum.lockThread", { id: threadId, locked: false }, admin);
    }
  });
});
