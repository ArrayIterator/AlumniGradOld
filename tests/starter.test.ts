import { afterEach, describe, expect, test } from "bun:test";
import { openDatabase } from "../src/server/db";
import { createApp } from "../src/server/app";
import { hashPassword, verifyPassword } from "../src/server/password";

const db = openDatabase(":memory:");
const app = createApp(db, "https://alumni.example");
afterEach(() => {
  db.run("DELETE FROM content");
  db.run("UPDATE modules SET enabled = 0");
});

describe("public pages", () => {
  test("renders SEO metadata and escapes untrusted content", async () => {
    db.run("INSERT INTO content (kind, slug, title, description, body, published) VALUES (?, ?, ?, ?, ?, 1)",
      ["articles", "hello", "</script><script>alert(1)</script>", "\"description", "<b>body</b>"]);
    const response = await app(new Request("https://alumni.example/articles/hello"));
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('<link rel="canonical" href="https://alumni.example/articles/hello">');
    expect(html).not.toContain("</script><script>alert(1)</script>");
    expect(html).toContain("&lt;b&gt;body&lt;/b&gt;");
    expect(html).toContain("application/ld+json");
  });

  test("unpublished content and disabled modules are unavailable", async () => {
    db.run("INSERT INTO content (kind, slug, title) VALUES ('pages', 'draft', 'Draft')");
    expect((await app(new Request("https://alumni.example/pages/draft"))).status).toBe(404);
    expect((await app(new Request("https://alumni.example/forum"))).status).toBe(404);
    db.run("UPDATE modules SET enabled = 1 WHERE name = 'forum'");
    expect((await app(new Request("https://alumni.example/forum"))).status).toBe(200);
  });
});

describe("JSON-RPC", () => {
  test("responds to requests, notifications, and malformed JSON", async () => {
    const request = (body: string) => app(new Request("https://alumni.example/api/rpc", {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
    }));
    const response = await request(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "modules.list" }));
    expect((await response.json()).result.forum).toBe(false);
    expect((await request(JSON.stringify({ jsonrpc: "2.0", method: "modules.list" }))).status).toBe(204);
    expect((await (await request("{")).json()).error.code).toBe(-32700);
  });
});

test("Argon2id hashing enforces minimum parameters and verifies passwords", async () => {
  await expect(hashPassword("password", 1024)).rejects.toThrow();
  const hash = await hashPassword("password", 8192);
  expect(await verifyPassword("password", hash)).toBe(true);
  expect(await verifyPassword("wrong", hash)).toBe(false);
});
