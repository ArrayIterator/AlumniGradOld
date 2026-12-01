import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, test } from "bun:test";

const ddl = await Bun.file(new URL("../migrations/0001_baseline.sql", import.meta.url)).text();
let db: Database;
const uuid = () => crypto.randomUUID();

beforeAll(() => {
  db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(ddl);
});

describe("portable schema on SQLite", () => {
  test("creates every table", () => {
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name);
    const declared = [...ddl.matchAll(/^CREATE TABLE (\w+)/gm)].map((m) => m[1]);
    expect(tables.sort()).toEqual(declared.sort() as string[]);
  });

  test("uses no engine-specific syntax", () => {
    const code = ddl.replace(/--[^\n]*/g, "");
    expect(code).not.toMatch(
      /AUTO_INCREMENT|AUTOINCREMENT|\bSERIAL\b|\bENUM\s*\(|\bJSONB?\b|\bUNSIGNED\b|`/i,
    );
  });

  test("members are always external", () => {
    expect(() =>
      db.run(
        "INSERT INTO members (id, member_type, email, display_name) VALUES (?, 'internal', 'x@y.z', 'X')",
        [uuid()],
      ),
    ).toThrow();
  });

  test("session scope cannot mix users and members", () => {
    const u = uuid();
    const m = uuid();
    db.run("INSERT INTO users (id, email, username, display_name) VALUES (?, ?, ?, 'U')", [
      u,
      `${u}@x.id`,
      u.slice(0, 8),
    ]);
    db.run("INSERT INTO members (id, email, display_name) VALUES (?, ?, 'M')", [m, `${m}@x.id`]);
    const exp = "2030-01-01 00:00:00";
    db.run(
      "INSERT INTO sessions (id, scope, user_id, csrf_secret, expires_at) VALUES (?, 'users', ?, ?, ?)",
      [uuid(), u, "c".repeat(64), exp],
    );
    expect(() =>
      db.run(
        "INSERT INTO sessions (id, scope, member_id, csrf_secret, expires_at) VALUES (?, 'users', ?, ?, ?)",
        [uuid(), m, "c".repeat(64), exp],
      ),
    ).toThrow();
    expect(() =>
      db.run(
        "INSERT INTO sessions (id, scope, user_id, member_id, csrf_secret, expires_at) VALUES (?, 'members', ?, ?, ?, ?)",
        [uuid(), u, m, "c".repeat(64), exp],
      ),
    ).toThrow();
  });

  test("foreign keys are enforced", () => {
    expect(() =>
      db.run("INSERT INTO role_grants (role_id, grant_key) VALUES (?, 'article:read')", [uuid()]),
    ).toThrow(/FOREIGN KEY/);
  });

  test("tickets require exactly one holder", () => {
    const e = uuid();
    db.run(
      "INSERT INTO events (id, slug, title, starts_at, capacity) VALUES (?, ?, 'E', '2026-12-15 18:00:00', 10)",
      [e, e],
    );
    expect(() =>
      db.run("INSERT INTO tickets (id, code, event_id, hmac_signature) VALUES (?, 'AG-1', ?, ?)", [
        uuid(),
        e,
        "a".repeat(64),
      ]),
    ).toThrow();
  });

  test("MCP SQL rules reject unknown effects", () => {
    expect(() =>
      db.run("INSERT INTO mcp_rules (id, name, match_expression, effect) VALUES (?, 'r', '*', 'yolo')", [
        uuid(),
      ]),
    ).toThrow();
  });
});
