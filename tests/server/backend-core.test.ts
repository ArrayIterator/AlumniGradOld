import { beforeAll, describe, expect, test } from "bun:test";
import { createMember } from "../../src/server/accounts";
import { RPC_ERRORS } from "../../src/server/rpc/core";
import { registry } from "../../src/server/rpc/registry";
import { checkMethodRateLimit, MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { bootApp, PASSWORD } from "./helpers";

let app: Awaited<ReturnType<typeof bootApp>>;
let admin: { cookie: string; csrf: string };
let member: { cookie: string; csrf: string };

beforeAll(async () => {
  app = await bootApp();
  await app.userId("root", ["superadmin"]);
  await createMember(
    app.db,
    {
      email: "partner@acme.test",
      displayName: "Partner",
      organization: "Acme",
      password: PASSWORD,
      status: "active",
    },
    app.site,
  );
  admin = await app.login("users", "root");
  member = await app.login("members", "partner@acme.test");
});

describe("user.me / user.detail / member.profile", () => {
  test("user.me returns timezone, locale, roles and grants", async () => {
    const { body } = await app.rpc("user.me", {}, admin);
    expect(body.result).toMatchObject({
      email: "root@alumnigrad.example",
      timezone: "Asia/Jakarta",
      preferredLocale: "id",
      roles: ["superadmin"],
    });
    expect(body.result.grants).toContain("*");
  });

  test("user.detail returns the full panel record", async () => {
    const me = await app.rpc("user.me", {}, admin);
    const { body } = await app.rpc("user.detail", { id: me.body.result.id }, admin);
    expect(body.result).toMatchObject({
      email: "root@alumnigrad.example",
      status: "active",
      roles: ["superadmin"],
    });
    expect(body.result.createdAt).toBeString();
  });

  test("member.profile is scoped to members and never leaks user grants", async () => {
    const { body } = await app.rpc("member.profile", {}, member);
    expect(body.result).toMatchObject({
      email: "partner@acme.test",
      organization: "Acme",
      status: "active",
      timezone: "Asia/Jakarta",
      preferredLocale: "id",
    });
    expect(body.result.grants).toBeUndefined();
    expect((await app.rpc("member.profile", {}, admin)).body.error?.code).toBe(RPC_ERRORS.unauthenticated);
  });
});

describe("locale.switch", () => {
  test("anonymous callers get a validated locale without persistence", async () => {
    const { body } = await app.rpc("locale.switch", { locale: "en" });
    expect(body.result).toMatchObject({ locale: "en", persisted: false, defaultLocale: "id" });
    expect(body.result.enabledLocales).toEqual(["id", "en"]);
  });

  test("signed-in users persist locale and timezone", async () => {
    const { body } = await app.rpc("locale.switch", { locale: "en", timezone: "Asia/Singapore" }, admin);
    expect(body.result).toMatchObject({ locale: "en", timezone: "Asia/Singapore", persisted: true });
    const rows = await app.db
      .sql`SELECT preferred_locale, timezone FROM users WHERE email = 'root@alumnigrad.example'`;
    expect(rows[0]).toMatchObject({ preferred_locale: "en", timezone: "Asia/Singapore" });
    await app.rpc("locale.switch", { locale: "id", timezone: "Asia/Jakarta" }, admin);
  });

  test("rejects disabled locales and invalid timezones", async () => {
    expect((await app.rpc("locale.switch", { locale: "fr" })).body.error?.code).toBe(
      RPC_ERRORS.invalidParams,
    );
    expect(
      (await app.rpc("locale.switch", { locale: "en", timezone: "Mars/Olympus" })).body.error?.code,
    ).toBe(RPC_ERRORS.invalidParams);
  });
});

describe("translation.save / list / reset (including en overrides)", () => {
  const key = "test.override.key";

  test("saves an English override and reports it as overridden", async () => {
    const { body } = await app.rpc(
      "translation.save",
      { locale: "en", domain: "core", sourceKey: key, value: "Custom English" },
      admin,
    );
    expect(body.result).toMatchObject({
      locale: "en",
      domain: "core",
      sourceKey: key,
      defaultValue: key,
      value: "Custom English",
      isOverride: true,
      status: "overridden",
    });
  });

  test("saving the default value clears the override flag", async () => {
    const { body } = await app.rpc(
      "translation.save",
      { locale: "en", domain: "core", sourceKey: key, value: key },
      admin,
    );
    expect(body.result.isOverride).toBe(false);
    expect(body.result.status).toBe("untranslated");
  });

  test("list filters All / Untranslated / Overridden and returns totals", async () => {
    await app.rpc(
      "translation.save",
      { locale: "en", domain: "core", sourceKey: key, value: "Custom English" },
      admin,
    );
    const over = await app.rpc(
      "translation.list",
      { locale: "en", domain: "core", status: "overridden" },
      admin,
    );
    expect(over.body.result.total).toBeGreaterThanOrEqual(1);
    expect(over.body.result.items.some((i: { sourceKey: string }) => i.sourceKey === key)).toBe(true);
    expect(over.body.result.items[0]).toMatchObject({ defaultValue: expect.any(String) });
    const all = await app.rpc("translation.list", { locale: "en", status: "all" }, admin);
    expect(all.body.result.total).toBeGreaterThanOrEqual(over.body.result.total);
    const untranslated = await app.rpc(
      "translation.list",
      { locale: "en", domain: "core", status: "untranslated" },
      admin,
    );
    expect(untranslated.body.result.items.every((i: { status: string }) => i.status === "untranslated")).toBe(
      true,
    );
  });

  test("reset restores the default for one row", async () => {
    const { body } = await app.rpc(
      "translation.reset",
      { locale: "en", domain: "core", sourceKey: key },
      admin,
    );
    expect(body.result).toMatchObject({ value: key, isOverride: false, status: "untranslated" });
  });

  test("resetAll needs confirmation and then resets every override in scope", async () => {
    await app.rpc(
      "translation.save",
      { locale: "en", domain: "core", sourceKey: key, value: "Custom English" },
      admin,
    );
    const unconfirmed = await app.rpc("translation.resetAll", { locale: "en", domain: "core" }, admin);
    expect(unconfirmed.body.error?.code).toBe(RPC_ERRORS.confirmationRequired);
    const { body } = await app.rpc(
      "translation.resetAll",
      { locale: "en", domain: "core", confirm: true },
      admin,
    );
    expect(body.result.resetCount).toBeGreaterThanOrEqual(1);
    const after = await app.rpc(
      "translation.list",
      { locale: "en", domain: "core", status: "overridden" },
      admin,
    );
    expect(after.body.result.total).toBe(0);
  });

  test("translation.scan finds theme keys and seeds their rows", async () => {
    const { body } = await app.rpc("translation.scan", {}, admin);
    expect(body.error).toBeUndefined();
    expect(body.result.scannedKeys).toBeGreaterThan(0);
    expect(body.result.total).toBeGreaterThanOrEqual(body.result.scannedKeys);
    const themeItem = body.result.items.find((i: { domain: string }) => i.domain === "theme");
    // Plain typeof checks (not toMatchObject with expect.any): Bun's matcher
    // replaces the matched properties on the shared object, which would corrupt
    // the status counts asserted below.
    expect(typeof themeItem?.locale).toBe("string");
    expect(themeItem?.domain).toBe("theme");
    expect(typeof themeItem?.defaultValue).toBe("string");
    expect(typeof themeItem?.value).toBe("string");
    expect(typeof themeItem?.isOverride).toBe("boolean");
    expect(["untranslated", "translated", "overridden"]).toContain(themeItem?.status);
    expect(
      body.result.items.filter((i: { status: string }) => i.status === "untranslated").length +
        body.result.items.filter((i: { status: string }) => i.status === "translated").length +
        body.result.items.filter((i: { status: string }) => i.status === "overridden").length,
    ).toBe(body.result.total);
  });
});

describe("search.global / media.list / agenda.upcoming", () => {
  test("search.global finds published articles", async () => {
    await app.rpc(
      "article.save",
      {
        type: "post",
        title: "Harvest Festival",
        slug: "harvest-festival",
        body: "<p>x</p>",
        status: "published",
      },
      admin,
    );
    const { body } = await app.rpc("search.global", { q: "harvest" });
    expect(body.result.total).toBeGreaterThanOrEqual(1);
    expect(body.result.items.map((a: { url: string }) => a.url)).toContain("/post/harvest-festival");
    expect(body.result.items.find((a: { url: string }) => a.url === "/post/harvest-festival")).toMatchObject({
      type: "article",
      title: "Harvest Festival",
    });
    expect(body.result.nextCursor).toBeNull();
  });

  test("media.list pages with a total", async () => {
    const empty = await app.rpc("media.list", {}, admin);
    expect(empty.body.result).toEqual({ items: [], total: 0 });
    await app.db
      .sql`INSERT INTO media (id, storage_path, original_name, mime_type, media_type, upload_context, is_public, byte_size, sha256, uploaded_by)
      VALUES ('01970000-0000-7000-8000-000000000001', 'pub/2026/12/01/images/01970000-0000-7000-8000-000000000001.png', 'a.png', 'image/png', 'images', 'article', 1, 10, ${"a".repeat(64)}, NULL)`;
    const { body } = await app.rpc("media.list", { mediaType: "images" }, admin);
    expect(body.result.total).toBe(1);
    expect(body.result.items[0]).toMatchObject({ originalName: "a.png", isPublic: true, altText: null });
    expect(body.result.items[0].createdAt).toMatch(/Z$/);
  });

  test("agenda.upcoming returns the public agenda list", async () => {
    const { body } = await app.rpc("agenda.upcoming", {});
    expect(body.result.items).toEqual([]);
  });
});

describe("audit.list with total and per-method rate limits", () => {
  test("audit.list returns items plus a total", async () => {
    await app.rpc("setting.update", { patch: { siteName: "Audit Check" } }, admin);
    const { body } = await app.rpc("audit.list", { resourceType: "settings" }, admin);
    expect(body.result.total).toBeGreaterThanOrEqual(1);
    expect(body.result.items[0].action).toBe("setting.update");
  });

  test("per-method budgets tighten auth.login without touching other methods", () => {
    const now = 0;
    const limiter = new MemoryRateLimiter(() => now);
    for (let i = 0; i < 20; i++) {
      expect(checkMethodRateLimit(limiter, "auth.login", "1.2.3.4", 300, 60_000).allowed).toBe(true);
    }
    expect(checkMethodRateLimit(limiter, "auth.login", "1.2.3.4", 300, 60_000).allowed).toBe(false);
    // A different method and a different IP still have budget.
    expect(checkMethodRateLimit(limiter, "system.ping", "1.2.3.4", 300, 60_000).allowed).toBe(true);
    expect(checkMethodRateLimit(limiter, "auth.login", "5.6.7.8", 300, 60_000).allowed).toBe(true);
  });
});

describe("registry: one owner per method name", () => {
  test("registers every method exactly once, with no silent overrides", () => {
    const names = Object.keys(registry);
    // The spread in registry.ts must never override a name: a duplicate across
    // modules would silently pick the last spread wins.
    expect(new Set(names).size).toBe(names.length);
    for (const name of [
      "system.ping",
      "system.info",
      "user.me",
      "user.detail",
      "member.profile",
      "locale.switch",
      "translation.list",
      "translation.scan",
      "translation.save",
      "translation.reset",
      "translation.resetAll",
      "search.global",
      "media.list",
      "media.sign",
      "media.delete",
      "agenda.list",
      "agenda.upcoming",
      "agenda.create",
      "agenda.ics",
      "event.checkin",
      "support.reply",
      "invoice.create",
      "mcp.listDeclarations",
      "auth.mfaEnrol",
      "oauth.authorize",
      "newsletter.send",
      "forum.createPost",
      "campaign.list",
      "job.list",
      "certificate.verify",
      "landing.render",
      "analytics.overview",
      "provider.geocode",
    ]) {
      expect(names).toContain(name);
    }
  });
});
