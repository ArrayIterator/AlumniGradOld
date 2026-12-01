import { describe, expect, test } from "bun:test";
import { createUser } from "../../src/server/accounts";
import { redact } from "../../src/server/audit";
import { hashPassword, needsRehash, validatePassword, verifyPassword } from "../../src/server/auth/password";
import { hasGrant, SYSTEM_ROLES } from "../../src/server/auth/rbac";
import { loadConfig, parseListen } from "../../src/server/config";
import { listPublic, saveArticle } from "../../src/server/content/articles";
import { isSafeUrl, sanitizeHtml } from "../../src/server/content/sanitize";
import { dialectOf, fromDbTime, likeEscape, toDbTime } from "../../src/server/db";
import { splitStatements } from "../../src/server/db/migrate";
import { clientIp, MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";
import {
  DEFAULT_SETTINGS,
  settingsRisks,
  validateSettingsPatch,
  validateSiteUrl,
} from "../../src/shared/settings";
import { freshDb } from "./helpers";

describe("config", () => {
  test("parses TCP and unix socket listeners", () => {
    expect(parseListen("3000")).toEqual({ kind: "tcp", hostname: "127.0.0.1", port: 3000 });
    expect(parseListen("0.0.0.0:8080")).toEqual({ kind: "tcp", hostname: "0.0.0.0", port: 8080 });
    expect(parseListen("unix:/dev/shm/alumnigrad.sock")).toEqual({
      kind: "unix",
      path: "/dev/shm/alumnigrad.sock",
    });
    expect(() => parseListen("99999")).toThrow();
  });

  test("production refuses a missing or short APP_SECRET", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/APP_SECRET/);
    expect(() => loadConfig({ NODE_ENV: "production", APP_SECRET: "short" })).toThrow(/APP_SECRET/);
    expect(loadConfig({ NODE_ENV: "production", APP_SECRET: "x".repeat(32) }).env).toBe("production");
  });
});

describe("database helpers", () => {
  test("detects dialects", () => {
    expect(dialectOf(":memory:")).toBe("sqlite");
    expect(dialectOf("sqlite://storage/a.db")).toBe("sqlite");
    expect(dialectOf("postgres://u@h/db")).toBe("postgres");
    expect(dialectOf("mariadb://u@h/db")).toBe("mysql");
    expect(() => dialectOf("mssql://u@h/db")).toThrow();
  });

  test("round-trips UTC timestamps as whole seconds (MySQL TIMESTAMP(0) rounds fractions)", () => {
    const d = new Date("2026-03-04T05:06:07Z");
    expect(toDbTime(d)).toBe("2026-03-04 05:06:07");
    // Milliseconds are dropped, never rounded up: MySQL would round 07.789 into 08,
    // which made a just-published article invisible to `published_at <= now`.
    expect(toDbTime(new Date("2026-03-04T05:06:07.789Z"))).toBe("2026-03-04 05:06:07");
    expect(toDbTime(new Date("2026-03-04T05:06:07.123Z"))).toBe("2026-03-04 05:06:07");
    expect(fromDbTime("2026-03-04 05:06:07")).toBe("2026-03-04T05:06:07.000Z");
    // Fractional literals from older rows (and PostgreSQL reads) still parse.
    expect(fromDbTime("2026-03-04 05:06:07.123")).toBe("2026-03-04T05:06:07.123Z");
    expect(fromDbTime(d)).toBe(d.toISOString());
    expect(fromDbTime(null)).toBeNull();
  });

  test("a just-published article is visible immediately, even with ms >= 500", async () => {
    // Regression test for the MySQL portability failure: with milliseconds in
    // `published_at`, MySQL rounded 10:02:15.789 up to 10:02:16, so the article
    // failed `published_at <= now` and `listPublic` returned 0 — about half of
    // CI runs. The stored value must carry no fractional part on any engine.
    const db = await freshDb();
    try {
      const site = await new SettingsStore(db).update({ siteName: "Units" }, null);
      const authorId = await createUser(
        db,
        {
          email: "u@x.test",
          username: "u",
          displayName: "U",
          password: "unit test password",
          status: "active",
          roles: ["superadmin"],
        },
        site,
      );
      const now = new Date();
      now.setMilliseconds(789);
      const saved = await saveArticle(
        db,
        null,
        {
          type: "post",
          title: "Rounding proof",
          slug: "rounding-proof",
          excerpt: null,
          body: "<p>ok</p>",
          status: "published",
          seoTitle: null,
          seoDescription: null,
          canonicalUrl: null,
          noindex: false,
          publishedAt: now.toISOString(),
        },
        authorId,
      );
      const [raw] = await db.sql`SELECT published_at AS p FROM articles WHERE id = ${saved.id}`;
      expect(fromDbTime((raw as Record<string, unknown>).p)).toMatch(/\.000Z$/);
      expect((await listPublic(db, "post", 10)).total).toBe(1);
    } finally {
      await db.close();
    }
  });

  test("escapes LIKE wildcards", () => expect(likeEscape("50%_off!")).toBe("50!%!_off!!"));

  test("splits migrations on statement boundaries and drops comments", () => {
    expect(
      splitStatements("-- c\nCREATE TABLE a (x TEXT);\n\nCREATE TABLE b (y TEXT DEFAULT ';');\n"),
    ).toEqual(["CREATE TABLE a (x TEXT)", "CREATE TABLE b (y TEXT DEFAULT ';')"]);
  });
});

describe("passwords", () => {
  test("hashes with argon2id at the configured memory cost and verifies", async () => {
    const hash = await hashPassword("a long enough password", { argonMemoryKib: 8192 });
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=8192,t=2,/);
    expect(await verifyPassword("a long enough password", hash)).toBe(true);
    expect(await verifyPassword("wrong password!", hash)).toBe(false);
    expect(await verifyPassword("anything", null)).toBe(false);
    expect(needsRehash(hash, { argonMemoryKib: 8192 })).toBe(false);
    expect(needsRehash(hash, { argonMemoryKib: 20480 })).toBe(true);
    expect(needsRehash("$2b$10$bcrypt", { argonMemoryKib: 8192 })).toBe(true);
  });

  test("never hashes below the policy floor", async () => {
    expect(await hashPassword("a long enough password", { argonMemoryKib: 1024 })).toContain("m=8192,");
  });

  test("bounds password length", () => {
    expect(validatePassword("short")).not.toBeNull();
    expect(validatePassword("x".repeat(257))).not.toBeNull();
    expect(validatePassword("x".repeat(12))).toBeNull();
  });
});

describe("rbac", () => {
  test("honors exact, resource and global wildcards", () => {
    expect(hasGrant(new Set(["article:read"]), "article:read")).toBe(true);
    expect(hasGrant(new Set(["article:read"]), "article:publish")).toBe(false);
    expect(hasGrant(new Set(["article:*"]), "article:publish")).toBe(true);
    expect(hasGrant(new Set(["*"]), "settings:update")).toBe(true);
  });

  test("only superadmin may change settings or modules", () => {
    for (const [slug, role] of Object.entries(SYSTEM_ROLES)) {
      if (slug === "superadmin") {
        continue;
      }
      expect(role.grants).not.toContain("settings:update");
      expect(role.grants).not.toContain("module:toggle");
    }
  });
});

describe("rate limiter", () => {
  test("blocks after the limit and recovers when the window slides", () => {
    let now = 0;
    const limiter = new MemoryRateLimiter(() => now);
    expect(limiter.hit("k", 2, 1000).allowed).toBe(true);
    expect(limiter.hit("k", 2, 1000).allowed).toBe(true);
    const blocked = limiter.hit("k", 2, 1000);
    expect(blocked).toEqual({ allowed: false, remaining: 0, retryAfter: 1 });
    now = 1001;
    expect(limiter.hit("k", 2, 1000).allowed).toBe(true);
  });

  test("short windows do not sweep buckets of longer windows", () => {
    let now = 0;
    const limiter = new MemoryRateLimiter(() => now);
    limiter.hit("login", 1, 15 * 60_000);
    now = 2 * 60_000;
    limiter.hit("rpc", 100, 60_000);
    expect(limiter.hit("login", 1, 15 * 60_000).allowed).toBe(false);
  });

  test("uses the proxy-appended X-Forwarded-For hop", () => {
    const req = new Request("http://x/", { headers: { "x-forwarded-for": "6.6.6.6, 1.2.3.4" } });
    expect(clientIp(req, "10.0.0.1", 1)).toBe("1.2.3.4");
    expect(clientIp(req, "10.0.0.1", 2)).toBe("6.6.6.6");
  });

  test("ignores proxy headers unless the proxy is trusted", () => {
    const req = new Request("http://x/", {
      headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.1", "cf-connecting-ip": "5.6.7.8" },
    });
    expect(clientIp(req, "127.0.0.1", 0)).toBe("127.0.0.1");
    expect(clientIp(req, "127.0.0.1", 1)).toBe("5.6.7.8");
  });
});

describe("sanitizer", () => {
  test("removes scripts, handlers, unsafe URLs and unknown tags", async () => {
    const html = await sanitizeHtml(
      `<p onclick="x()">Hi <a href="javascript:alert(1)" target="_blank">x</a><script>alert(1)</script><custom><b>k</b></custom><img src="/a.png" onerror="y"><iframe src="https://e"></iframe><!-- c --></p>`,
    );
    expect(html).toBe(
      `<p>Hi <a target="_blank" rel="noopener noreferrer">x</a><b>k</b><img src="/a.png"></p>`,
    );
  });

  test("keeps safe links", async () => {
    expect(await sanitizeHtml(`<a href="https://alumnigrad.example" class="x">ok</a>`)).toBe(
      `<a href="https://alumnigrad.example" class="x">ok</a>`,
    );
    expect(isSafeUrl("//evil.example")).toBe(false);
    expect(isSafeUrl(" JAVASCRIPT:alert(1)")).toBe(false);
  });
});

describe("settings validation", () => {
  test("site URL must be a bare origin", () => {
    expect(validateSiteUrl("https://alumni.alumnigrad.example")).toBeNull();
    // Empty means the site is global (domain-agnostic), not a missing value.
    expect(validateSiteUrl("")).toBeNull();
    for (const bad of [
      "https://alumni.alumnigrad.example/",
      "https://u:p@alumni.alumnigrad.example",
      "ftp://x.y",
      "https://x.y/path",
      "https://x.y?q=1",
    ]) {
      expect(validateSiteUrl(bad)).not.toBeNull();
    }
  });

  test("rejects unknown keys, reserved panel slugs and weak argon settings", () => {
    const { errors } = validateSettingsPatch({ nope: 1, panelSlug: "api", argonMemoryKib: 1024 });
    expect(Object.keys(errors).sort()).toEqual(["_", "argonMemoryKib", "panelSlug"]);
    expect(errors._).toContain("nope");
  });

  test("flags high-risk changes", () => {
    expect(
      settingsRisks(DEFAULT_SETTINGS, { siteUrl: "https://other.example", hostMode: "allow_any" }),
    ).toEqual(["site_url_change", "host_mode_allow_any"]);
    expect(settingsRisks(DEFAULT_SETTINGS, { siteName: "X" })).toEqual([]);
  });
});

describe("audit redaction", () => {
  test("masks secret-looking keys at any depth", () => {
    expect(redact({ password: "p", nested: { apiKey: "k", ok: 1 }, list: [{ token: "t" }] })).toEqual({
      password: "[redacted]",
      nested: { apiKey: "[redacted]", ok: 1 },
      list: [{ token: "[redacted]" }],
    });
  });
});
