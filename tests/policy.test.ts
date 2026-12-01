import { describe, expect, test } from "bun:test";
import {
  ARGON2ID_POLICY,
  isReadOnlySelect,
  isRpcMethod,
  RESERVED_SLUGS,
  resolveSchemePolicy,
  validateArgon2id,
  validatePanelSlug,
} from "../mockup/src/lib/policy";

describe("panel slug", () => {
  test.each(["dashboard", "admin", "nit-panel", "a1b", "x".repeat(32)])("accepts %s", (slug) => {
    expect(validatePanelSlug(slug)).toBeNull();
  });
  test.each(["ab", "x".repeat(33), "-admin", "admin-", "ad--min", "Admin", "ad_min", "ad min", "../x"])(
    "rejects %s",
    (slug) => {
      expect(validatePanelSlug(slug)).not.toBeNull();
    },
  );
  test.each(["api", "oauth", "portal", "attachments", "assets", "login"])("blocks reserved %s", (slug) => {
    expect(RESERVED_SLUGS).toContain(slug);
    expect(validatePanelSlug(slug)).toContain("reserved");
  });
});

describe("color scheme policy", () => {
  test("admin policy overrides user choice", () => {
    expect(resolveSchemePolicy("dark_only", "light", "light", false)).toBe("dark");
    expect(resolveSchemePolicy("light_only", "dark", "dark", true)).toBe("light");
  });
  test("user choice wins when all schemes are enabled", () => {
    expect(resolveSchemePolicy("all_enabled", "dark", "light", false)).toBe("dark");
  });
  test("system falls back to site default, then OS preference", () => {
    expect(resolveSchemePolicy("all_enabled", "system", "light", true)).toBe("light");
    expect(resolveSchemePolicy("all_enabled", "system", "system", true)).toBe("dark");
    expect(resolveSchemePolicy("all_enabled", "system", "system", false)).toBe("light");
  });
});

describe("Argon2id policy", () => {
  test("defaults satisfy the policy", () => {
    expect(validateArgon2id(ARGON2ID_POLICY.defaultMemoryKib, ARGON2ID_POLICY.defaultParallelism)).toBeNull();
    expect(ARGON2ID_POLICY.defaultMemoryKib).toBe(20480);
    expect(ARGON2ID_POLICY.defaultParallelism).toBe(2);
  });
  test("floor is 8192 KiB / parallelism 1", () => {
    expect(validateArgon2id(8192, 1)).toBeNull();
    expect(validateArgon2id(8191, 1)).not.toBeNull();
    expect(validateArgon2id(8192, 0)).not.toBeNull();
    expect(validateArgon2id(9000.5, 2)).not.toBeNull();
  });
});

describe("RPC namespaces", () => {
  test.each([
    "article.save",
    "media.list",
    "event.checkin",
    "support.reply",
    "invoice.create",
    "search.global",
    "module.toggle",
  ])("accepts %s", (m) => expect(isRpcMethod(m)).toBe(true));
  test.each(["save", "Article.save", "article.", ".save", "article..save", "article/save", "article.save()"])(
    "rejects %s",
    (m) => expect(isRpcMethod(m)).toBe(false),
  );
});

describe("MCP read-only SQL bindings", () => {
  test("allows a single SELECT / CTE", () => {
    expect(
      isReadOnlySelect(
        "SELECT city, COUNT(*) FROM event_registrations WHERE event_id = :event_id GROUP BY city",
      ),
    ).toBe(true);
    expect(isReadOnlySelect("with t as (select 1 as n) select n from t;")).toBe(true);
  });
  test.each([
    "DELETE FROM users",
    "SELECT 1; DROP TABLE users",
    "UPDATE users SET status = 'banned'",
    "SELECT * INTO backup FROM users",
    "/* hidden */ INSERT INTO users VALUES (1)",
    "PRAGMA foreign_keys = OFF",
  ])("rejects %s", (sql) => expect(isReadOnlySelect(sql)).toBe(false));
});
