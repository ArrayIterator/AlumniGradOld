import { beforeAll, describe, expect, test } from "bun:test";
import { createMember } from "../../src/server/accounts";
import { RPC_ERRORS } from "../../src/server/rpc/core";
import { bootApp, PASSWORD, SITE } from "./helpers";

let app: Awaited<ReturnType<typeof bootApp>>;
let admin: { cookie: string; csrf: string };
let author: { cookie: string; csrf: string };

beforeAll(async () => {
  app = await bootApp();
  // The redirect test below covers an explicitly configured site_url; pin it
  // here, because a fresh seed leaves site_url unconfigured (global).
  await app.settings.update({ siteUrl: SITE }, null);
  await app.userId("root", ["superadmin"]);
  await app.userId("writer", ["author"]);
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
  author = await app.login("users", "writer");
});

describe("http pipeline", () => {
  test("redirects foreign hosts to the canonical site URL", async () => {
    const res = await app.fetch(new Request("http://127.0.0.1:3000/archive?page=2"));
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`${SITE}/archive?page=2`);
  });

  test("sends security headers with a per-response nonce used by inline scripts", async () => {
    const res = await app.get("/");
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    const nonce = /'nonce-([a-f0-9]+)'/.exec(csp)?.[1];
    expect(nonce).toBeDefined();
    expect(await res.text()).toContain(`nonce="${nonce}"`);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("strict-transport-security")).toContain("max-age");
  });

  test("serves theme assets and blocks traversal", async () => {
    expect((await app.get("/assets/themes/default/css/theme.css")).status).toBe(200);
    expect((await app.get("/assets/themes/default/%2e%2e/theme.json")).status).toBe(404);
    expect((await app.get("/assets/themes/../package.json")).status).toBe(404);
  });

  test("unknown paths render the 404 hierarchy", async () => {
    const res = await app.get("/no-such-thing");
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("no such thing");
  });

  test("answers favicon requests without a 404", async () => {
    expect((await app.get("/favicon.ico")).status).toBe(204);
  });

  test("rejects non-GET public requests", async () => {
    expect((await app.get("/", { method: "POST" })).status).toBe(405);
  });
});

describe("authentication and sessions", () => {
  test("users and members sessions never cross scopes", async () => {
    const member = await app.login("members", "partner@acme.test");
    expect(member.csrf).toHaveLength(64);
    expect(member.cookie.startsWith("ag_member=")).toBe(true);
    const asUser = await app.rpc("auth.session", { scope: "users" }, member);
    expect(asUser.body.result).toBeNull();
    const memberViaUserCookie = await app.rpc(
      "article.list",
      {},
      { cookie: member.cookie.replace("ag_member", "ag_user"), csrf: member.csrf },
    );
    expect(memberViaUserCookie.body.error?.code).toBe(RPC_ERRORS.unauthenticated);
    expect(
      (await app.rpc("auth.login", { scope: "members", login: "root", password: PASSWORD })).body.error?.code,
    ).toBe(RPC_ERRORS.unauthenticated);
  });

  test("session cookies are HttpOnly, SameSite=Lax and Secure on HTTPS", async () => {
    const { res } = await app.rpc("auth.login", { scope: "users", login: "root", password: PASSWORD });
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/);
  });

  test("wrong passwords fail and repeated attempts are rate limited", async () => {
    const attempt = () =>
      app.rpc("auth.login", { scope: "users", login: "victim", password: "wrong password" });
    for (let i = 0; i < 5; i++) expect((await attempt()).body.error?.code).toBe(RPC_ERRORS.unauthenticated);
    const blocked = await attempt();
    expect(blocked.body.error?.code).toBe(RPC_ERRORS.rateLimited);
    expect(blocked.body.error?.data.retryAfter).toBeGreaterThan(0);
  });

  test("authenticated methods require the session CSRF token", async () => {
    expect((await app.rpc("article.list", {}, { cookie: admin.cookie, csrf: "x" })).body.error?.code).toBe(
      RPC_ERRORS.forbidden,
    );
    expect((await app.rpc("article.list", { type: "post" }, admin)).body.result.total).toBe(0);
  });

  test("cross-origin RPC calls are rejected", async () => {
    const { res } = await app.rpc("system.ping", {}, undefined, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  test("suspending a user revokes their sessions", async () => {
    const id = await app.userId("temp", ["editor"]);
    const temp = await app.login("users", "temp");
    expect((await app.rpc("user.setStatus", { id, status: "suspended" }, admin)).body.result.status).toBe(
      "suspended",
    );
    expect((await app.rpc("article.list", {}, temp)).body.error?.code).toBe(RPC_ERRORS.unauthenticated);
  });

  test("logout clears the session", async () => {
    const s = await app.login("users", "root");
    expect((await app.rpc("auth.logout", { scope: "users" }, s)).body.result).toEqual({ ok: true });
    expect((await app.rpc("auth.session", { scope: "users" }, s)).body.result).toBeNull();
  });
});

describe("json-rpc", () => {
  test("follows JSON-RPC 2.0 error semantics", async () => {
    const post = (body: string) =>
      app.fetch(
        new Request(`${SITE}/api/rpc`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        }),
      );
    expect((await (await post("{oops")).json()).error.code).toBe(RPC_ERRORS.parse);
    expect((await (await post('{"jsonrpc":"1.0","id":1,"method":"system.ping"}')).json()).error.code).toBe(
      RPC_ERRORS.invalidRequest,
    );
    expect((await (await post('{"jsonrpc":"2.0","id":1,"method":"constructor"}')).json()).error.code).toBe(
      RPC_ERRORS.methodNotFound,
    );
    expect((await post('{"jsonrpc":"2.0","method":"system.ping"}')).status).toBe(204);
    const batch = await (
      await post(
        '[{"jsonrpc":"2.0","id":1,"method":"system.ping"},{"jsonrpc":"2.0","id":2,"method":"nope.nope"}]',
      )
    ).json();
    expect(batch.map((r: { id: number }) => r.id)).toEqual([1, 2]);
    expect(batch[1].error.code).toBe(RPC_ERRORS.methodNotFound);
  });

  test("enforces RBAC grants", async () => {
    expect((await app.rpc("setting.update", { patch: { siteName: "X" } }, author)).body.error?.code).toBe(
      RPC_ERRORS.forbidden,
    );
    expect((await app.rpc("user.list", {}, author)).body.error?.message).toBe("Missing grant: user:read");
  });

  test("admins cannot grant superadmin under another spelling", async () => {
    await app.userId("boss", ["admin"]);
    const boss = await app.login("users", "boss");
    for (const role of ["SuperAdmin", " superadmin"]) {
      const res = await app.rpc(
        "user.create",
        {
          email: `x${role.length}@owlgraduation.example`,
          username: `x${role.length}x`,
          displayName: "X",
          password: PASSWORD,
          roles: [role],
        },
        boss,
      );
      expect(res.body.error?.code).toBe(RPC_ERRORS.forbidden);
    }
  });

  test("passwords with surrounding spaces still sign in", async () => {
    const password = ` ${PASSWORD} `;
    const created = await app.rpc(
      "user.create",
      { email: "space@owlgraduation.example", username: "spacey", displayName: "S", password },
      admin,
    );
    expect(created.body.error).toBeUndefined();
    const ok = await app.rpc("auth.login", { scope: "users", login: "spacey", password });
    expect(ok.body.result?.csrfToken).toBeString();
  });

  test("high-risk settings need explicit confirmation and every change is audited", async () => {
    const first = await app.rpc("setting.update", { patch: { hostMode: "allow_any" } }, admin);
    expect(first.body.error?.code).toBe(RPC_ERRORS.confirmationRequired);
    expect(first.body.error?.data.risks).toEqual(["host_mode_allow_any"]);
    const invalid = await app.rpc("setting.update", { patch: { panelSlug: "portal" } }, admin);
    expect(invalid.body.error?.data.errors.panelSlug).toBeDefined();
    const ok = await app.rpc("setting.update", { patch: { siteName: "Owl Graduation" } }, admin);
    expect(ok.body.result.siteName).toBe("Owl Graduation");
    const log = await app.rpc("audit.list", { resourceType: "settings" }, admin);
    expect(log.body.result.total).toBeGreaterThanOrEqual(1);
    expect(log.body.result.items[0]).toMatchObject({
      action: "setting.update",
      before: { siteName: expect.any(String) },
      after: { siteName: "Owl Graduation" },
    });
  });

  test("disabled modules hide their public pages", async () => {
    const nav = await app.rpc(
      "setting.update",
      { patch: { publicNavigation: [{ label: "Upcoming", url: "/events?when=soon" }] } },
      admin,
    );
    expect(nav.body.error).toBeUndefined();
    expect((await app.get("/events")).status).toBe(200);
    await app.rpc("module.toggle", { key: "events", enabled: false }, admin);
    expect((await app.get("/events")).status).toBe(404);
    const home = await (await app.get("/")).text();
    expect(home).not.toContain('href="/events"');
    expect(home).not.toContain("/events?when=soon");
    await app.rpc("module.toggle", { key: "events", enabled: true }, admin);
    const events = await (await app.get("/events")).text();
    expect(events).toContain("Belum ada acara mendatang");
    expect(await (await app.get("/")).text()).toContain('href="/events"');
  });
});

describe("articles and public rendering", () => {
  test("authors can draft but not publish", async () => {
    const draft = await app.rpc(
      "article.save",
      { type: "post", title: "Draft", slug: "draft", body: "<p>x</p>" },
      author,
    );
    expect(draft.body.result.status).toBe("draft");
    const publish = await app.rpc(
      "article.save",
      {
        id: draft.body.result.id,
        type: "post",
        title: "Draft",
        slug: "draft",
        body: "<p>x</p>",
        status: "published",
      },
      author,
    );
    expect(publish.body.error?.message).toBe("Missing grant: article:publish");
    expect((await app.get("/post/draft")).status).toBe(404);
  });

  test("published posts render escaped titles and sanitized bodies", async () => {
    const saved = await app.rpc(
      "article.save",
      {
        type: "post",
        title: "Reunion <2026>",
        slug: "reunion-2026",
        body: "<p>See you<script>alert(1)</script></p>",
        status: "published",
      },
      admin,
    );
    expect(saved.body.result.body).toBe("<p>See you</p>");
    const dup = await app.rpc(
      "article.save",
      { type: "post", title: "Dup", slug: "reunion-2026", body: "x" },
      admin,
    );
    expect(dup.body.error?.code).toBe(RPC_ERRORS.conflict);
    const html = await (await app.get("/post/reunion-2026")).text();
    expect(html).toContain("Reunion &lt;2026&gt;");
    expect(html).toContain("<p>See you</p>");
    expect(html).not.toContain("alert(1)");
    expect(html).toContain(
      '<link rel="canonical" href="https://alumni.owlgraduation.example/post/reunion-2026">',
    );
    expect(await (await app.get("/category/stories")).text()).toContain("/post/reunion-2026");
    expect(await (await app.get("/search?q=reunion")).text()).toContain("/post/reunion-2026");
    expect(await (await app.get("/")).text()).toContain("/post/reunion-2026");
  });

  test("scheduled articles stay hidden until their publish time", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    await app.rpc(
      "article.save",
      {
        type: "announcement",
        title: "Soon",
        slug: "soon",
        body: "x",
        status: "scheduled",
        publishedAt: future,
      },
      admin,
    );
    expect((await app.get("/announcements/soon")).status).toBe(404);
    const undated = await app.rpc(
      "article.save",
      { type: "announcement", title: "Never", slug: "never", body: "x", status: "scheduled" },
      admin,
    );
    expect(undated.body.error?.code).toBe(RPC_ERRORS.invalidParams);
  });

  test("honors saved canonical URLs, links categories and caps body size", async () => {
    await app.rpc(
      "article.save",
      {
        type: "post",
        title: "Mirror",
        slug: "mirror",
        body: "<p>x</p>",
        status: "published",
        canonicalUrl: "https://news.example.org/mirror",
      },
      admin,
    );
    const html = await (await app.get("/post/mirror")).text();
    expect(html).toContain('<link rel="canonical" href="https://news.example.org/mirror">');
    expect(html).toContain('href="/category/stories"');
    const bad = await app.rpc(
      "article.save",
      { type: "post", title: "Bad", slug: "bad", body: "x", canonicalUrl: "https://exa mple.org/" },
      admin,
    );
    expect(bad.body.error?.code).toBe(RPC_ERRORS.invalidParams);
    const expands = await app.rpc(
      "article.save",
      {
        type: "post",
        title: "Long",
        slug: "long",
        body: "x",
        canonicalUrl: `https://e.org/${"é".repeat(200)}`,
      },
      admin,
    );
    expect(expands.body.error?.code).toBe(RPC_ERRORS.invalidParams);
    const big = await app.rpc(
      "article.save",
      { type: "post", title: "Big", slug: "big", body: `<p>${"é".repeat(40_000)}</p>` },
      admin,
    );
    expect(big.body.error?.code).toBe(RPC_ERRORS.invalidParams);
  });

  test("maintenance mode returns 503 to visitors but not to signed-in users", async () => {
    await app.rpc("setting.update", { patch: { maintenanceMode: true } }, admin);
    const visitor = await app.get("/");
    expect(visitor.status).toBe(503);
    expect(await visitor.clone().text()).not.toContain("Expected back by");
    expect(visitor.headers.get("retry-after")).toBe("600");
    expect((await app.get("/", { headers: { cookie: admin.cookie } })).status).toBe(200);
    expect((await app.rpc("system.ping")).body.result.pong).toBe(true);
    await app.rpc("setting.update", { patch: { maintenanceMode: false } }, admin);
  });
});
