/**
 * Login UI + flow suite (member portal + staff panel).
 *
 * Drives the real HTTP/RPC layer (`bootApp`) with real seeded accounts: a
 * wrong password is rejected, a right one mints a scoped session cookie, the
 * two identity scopes never leak into each other, staff TOTP goes through
 * `auth.loginMfa` (and plain `auth.login` is never called for an MFA account
 * by the client flow), and the unauthenticated gate renders the sign-in form
 * itself — never a link back to the sign-in page. The gate tests render the
 * real `App` with `renderToString`; the flow tests drive the real client
 * `signIn` helper against the app over HTTP with a cookie jar.
 */
import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import coreEn from "../../locales/en.json";
import coreId from "../../locales/id.json";
import { AuthGate, resolveClientRoute } from "../../src/client/App";
import { signIn, signOut } from "../../src/client/lib/auth";
import { CLIENT_STRINGS, translate } from "../../src/client/lib/i18n";
import { RpcError } from "../../src/client/lib/rpc";
import { createMember } from "../../src/server/accounts";
import { confirmTotp, currentTotpCode, enrolTotp } from "../../src/server/auth/mfa";
import { TEST_APP_SECRET } from "../../src/server/config";
import { bootApp, PASSWORD, SITE } from "./helpers";

/** Seeded accounts for one app instance: a staff user and an external member. */
async function seedAccounts(app: Awaited<ReturnType<typeof bootApp>>) {
  const userId = await app.userId("staff", []);
  const memberId = await createMember(
    app.db,
    {
      email: "mina@owlgraduation.example",
      displayName: "Mina",
      organization: null,
      password: PASSWORD,
      status: "active",
    },
    app.site,
  );
  return { userId, memberId };
}

/**
 * `fetch` bound to a booted app that keeps cookies across calls, like a
 * browser with `credentials: "same-origin"` would.
 */
function jarFetch(app: Awaited<ReturnType<typeof bootApp>>): typeof fetch {
  let cookie = "";
  return (async (input: string | URL, init?: RequestInit) => {
    const headers: Record<string, string> = { ...(init?.headers as Record<string, string> | undefined) };
    if (cookie !== "") headers.cookie = cookie;
    const res = await app.fetch(new Request(new URL(String(input), SITE), { ...init, headers }));
    const setCookie = res.headers.get("set-cookie");
    if (setCookie !== null) cookie = setCookie.split(";")[0] ?? "";
    return res;
  }) as typeof fetch;
}

/** Renders the unauthenticated gate for one area (SSR uses the store's initial locale, `id`). */
function renderGate(area: "portal" | "panel"): string {
  return renderToString(<AuthGate area={area} panelSlug="dashboard" />);
}

describe("login pages serve the client shell", () => {
  test("GET /login serves the staff shell (200 HTML)", async () => {
    const app = await bootApp();
    const res = await app.get("/login");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain('<div id="root">');
  });

  test("GET /portal/login serves the member shell (200 HTML)", async () => {
    const app = await bootApp();
    const res = await app.get("/portal/login");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<div id="root">');
  });
});

describe("auth.login through real HTTP/RPC", () => {
  test("wrong password is rejected with -32001 and sets no session cookie", async () => {
    const app = await bootApp();
    await seedAccounts(app);
    const { res, body } = await app.rpc("auth.login", {
      scope: "members",
      login: "mina@owlgraduation.example",
      password: "not the password",
    });
    expect(res.status).toBe(200);
    expect(body.error?.code).toBe(-32001);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  test("member login mints an ag_member session and auth.session returns it", async () => {
    const app = await bootApp();
    await seedAccounts(app);
    const { res, body } = await app.rpc("auth.login", {
      scope: "members",
      login: "mina@owlgraduation.example",
      password: PASSWORD,
    });
    expect(body.error).toBeUndefined();
    expect(body.result?.account.scope).toBe("members");
    expect(body.result?.account.login).toBe("mina@owlgraduation.example");
    expect(body.result?.account.displayName).toBe("Mina");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("ag_member=");
    const session = await app.rpc("auth.session", { scope: "members" }, { cookie, csrf: "" });
    expect(session.body.result?.account.displayName).toBe("Mina");
    // The member cookie authenticates nothing in the staff scope.
    const staff = await app.rpc("auth.session", { scope: "users" }, { cookie, csrf: "" });
    expect(staff.body.result).toBeNull();
  });

  test("staff login by username mints an ag_user session, isolated from members", async () => {
    const app = await bootApp();
    await seedAccounts(app);
    const { res, body } = await app.rpc("auth.login", {
      scope: "users",
      login: "staff",
      password: PASSWORD,
    });
    expect(body.error).toBeUndefined();
    expect(body.result?.account.scope).toBe("users");
    expect(body.result?.account.login).toBe("staff");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("ag_user=");
    const member = await app.rpc("auth.session", { scope: "members" }, { cookie, csrf: "" });
    expect(member.body.result).toBeNull();
  });

  test("logout revokes the session and clears the cookie", async () => {
    const app = await bootApp();
    await seedAccounts(app);
    const { cookie, csrf } = await app.login("members", "mina@owlgraduation.example");
    const out = await app.rpc("auth.logout", { scope: "members" }, { cookie, csrf });
    expect(out.body.result).toEqual({ ok: true });
    expect(out.res.headers.get("set-cookie") ?? "").toContain("ag_member=;");
    const after = await app.rpc("auth.session", { scope: "members" }, { cookie, csrf });
    expect(after.body.result).toBeNull();
  });

  test("five wrong attempts rate-limit the account (-32029)", async () => {
    const app = await bootApp();
    await seedAccounts(app);
    for (let i = 0; i < 5; i += 1) {
      const attempt = await app.rpc("auth.login", {
        scope: "members",
        login: "mina@owlgraduation.example",
        password: "wrong password",
      });
      expect(attempt.body.error?.code).toBe(-32001);
    }
    const limited = await app.rpc("auth.login", {
      scope: "members",
      login: "mina@owlgraduation.example",
      password: PASSWORD,
    });
    expect(limited.body.error?.code).toBe(-32029);
  });
});

describe("staff MFA login", () => {
  test("mfaRequired probes enrolment without creating a session", async () => {
    const app = await bootApp();
    const { userId } = await seedAccounts(app);
    const unknown = await app.rpc("auth.mfaRequired", { login: "nobody@owlgraduation.example" });
    expect(unknown.body.result).toEqual({ required: false });
    const plain = await app.rpc("auth.mfaRequired", { login: "staff" });
    expect(plain.body.result).toEqual({ required: false });
    const enrolment = await enrolTotp(
      app.db,
      TEST_APP_SECRET,
      userId,
      "AlumniGrad",
      "staff@owlgraduation.example",
    );
    await confirmTotp(app.db, userId);
    const enrolled = await app.rpc("auth.mfaRequired", { login: "staff" });
    expect(enrolled.body.result).toEqual({ required: true });
    expect(enrolment.backupCodes).toHaveLength(8);
  });

  test("client signIn asks for MFA first and creates no half session", async () => {
    const app = await bootApp();
    const { userId } = await seedAccounts(app);
    const enrolment = await enrolTotp(
      app.db,
      TEST_APP_SECRET,
      userId,
      "AlumniGrad",
      "staff@owlgraduation.example",
    );
    await confirmTotp(app.db, userId);
    const fetchImpl = jarFetch(app);
    const first = await signIn("users", "staff", PASSWORD, undefined, fetchImpl);
    expect(first).toEqual({ mfaRequired: true, account: null, csrfToken: null });
    // No session was minted by the probe step.
    const session = await app.rpc("auth.session", { scope: "users" });
    expect(session.body.result).toBeNull();
    const second = await signIn("users", "staff", PASSWORD, currentTotpCode(enrolment.secret), fetchImpl);
    expect(second.mfaRequired).toBe(false);
    expect(second.account?.scope).toBe("users");
    expect(second.account?.login).toBe("staff");
    const rows: { mfa_passed: number }[] = await app.db
      .sql`SELECT mfa_passed FROM sessions WHERE user_id = ${userId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.mfa_passed).toBe(1);
  });

  test("loginMfa rejects a wrong code and is users-only", async () => {
    const app = await bootApp();
    const { userId } = await seedAccounts(app);
    const enrolment = await enrolTotp(
      app.db,
      TEST_APP_SECRET,
      userId,
      "AlumniGrad",
      "staff@owlgraduation.example",
    );
    await confirmTotp(app.db, userId);
    const wrong = await app.rpc("auth.loginMfa", {
      scope: "users",
      login: "staff",
      password: PASSWORD,
      code: "000000",
    });
    expect(wrong.body.error?.code).toBe(-32001);
    expect(currentTotpCode(enrolment.secret)).not.toBe("000000");
    const members = await app.rpc("auth.loginMfa", {
      scope: "members",
      login: "mina@owlgraduation.example",
      password: PASSWORD,
      code: "000000",
    });
    expect(members.body.error?.code).toBe(-32602);
  });

  test("client signIn signs a member in with no MFA step", async () => {
    const app = await bootApp();
    await seedAccounts(app);
    const fetchImpl = jarFetch(app);
    await expect(
      signIn("members", "mina@owlgraduation.example", "wrong password", undefined, fetchImpl),
    ).rejects.toThrow(RpcError);
    const ok = await signIn("members", "mina@owlgraduation.example", PASSWORD, undefined, fetchImpl);
    expect(ok.mfaRequired).toBe(false);
    expect(ok.account?.scope).toBe("members");
    expect(ok.account?.displayName).toBe("Mina");
    try {
      await signIn("members", "mina@owlgraduation.example", "wrong password", undefined, fetchImpl);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(RpcError);
      expect((error as RpcError).code).toBe(-32001);
    }
  });
});

describe("unauthenticated gate renders the sign-in form", () => {
  test("routes resolve /login to the panel and /portal/login to the portal", () => {
    expect(resolveClientRoute("/login", "dashboard")).toEqual({ area: "panel", rel: "/login" });
    expect(resolveClientRoute("/portal/login", "dashboard")).toEqual({ area: "portal", rel: "/login" });
    expect(resolveClientRoute("/portal/events", "dashboard")).toEqual({ area: "portal", rel: "/events" });
    expect(resolveClientRoute("/dashboard", "dashboard")).toEqual({ area: "panel", rel: "/" });
  });

  test("portal gate shows the member form, never a link to itself", () => {
    const html = renderGate("portal");
    expect(html).toContain("<form");
    expect(html).toContain('type="password"');
    expect(html).toContain('id="login-identifier"');
    expect(html).toContain("Masuk anggota");
    expect(html).not.toContain('href="/portal/login"');
    expect(html).not.toContain('href="/login"');
  });

  test("panel gate shows the staff form, never a link to itself", () => {
    const html = renderGate("panel");
    expect(html).toContain("<form");
    expect(html).toContain('type="password"');
    expect(html).toContain("Masuk alumni &amp; staf");
    expect(html).not.toContain('href="/login"');
    expect(html).not.toContain('href="/portal/login"');
  });

  test("form strings translate in both locales", () => {
    expect(translate("en", "Member login")).toBe("Member login");
    expect(translate("id", "Member login")).toBe("Masuk anggota");
    expect(translate("en", "Password")).toBe("Password");
    expect(translate("id", "Password")).toBe("Kata sandi");
    expect(translate("en", "Sign out")).toBe("Sign out");
    expect(translate("id", "Sign out")).toBe("Keluar");
    expect(translate("en", "Incorrect email or username, or password.")).toBe(
      "Incorrect email or username, or password.",
    );
    expect(translate("id", "Incorrect email or username, or password.")).toBe(
      "Email atau nama pengguna, atau kata sandi salah.",
    );
    // Unknown locale falls back to English, unknown key to the key itself.
    expect(translate("xx", "Sign in")).toBe("Sign in");
    expect(translate("id", "No such string")).toBe("No such string");
  });

  test("client string table matches the core locale bundles exactly", () => {
    // The client carries its own copy of the login strings so `locales/*.json`
    // stay out of the static import graph from server.ts (see vercel.test.ts);
    // this test is the parity lock — a drifted copy fails here, not silently.
    const en = CLIENT_STRINGS.en ?? {};
    const id = CLIENT_STRINGS.id ?? {};
    expect(Object.keys(en).sort()).toEqual(Object.keys(id).sort());
    for (const [key, idValue] of Object.entries(id)) {
      expect(coreId[key as keyof typeof coreId]).toBe(idValue);
      // Key sets are proven identical above, so the en entry exists too.
      expect(coreEn[key as keyof typeof coreEn]).toBe(en[key] as string);
    }
  });

  test("client signOut revokes the session (logout reachable after login)", async () => {
    const app = await bootApp();
    await seedAccounts(app);
    const fetchImpl = jarFetch(app);
    const signedIn = await signIn("members", "mina@owlgraduation.example", PASSWORD, undefined, fetchImpl);
    expect(signedIn.account?.displayName).toBe("Mina");
    if (signedIn.mfaRequired) throw new Error("expected a session, got an MFA challenge");
    await signOut("members", signedIn.csrfToken, fetchImpl);
    const after = await app.rpc("auth.session", { scope: "members" });
    expect(after.body.result).toBeNull();
  });
});
