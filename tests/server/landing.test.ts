/** Landing builder RPC tests: section validation, sanitization, render resolution. */
import { describe, expect, test } from "bun:test";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import type { RpcRegistry } from "../../src/server/rpc/core";
import { landingMethods } from "../../src/server/rpc/methods/landing";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";
import { bootApp, SITE } from "./helpers";

type Loose = Record<string, unknown>;
type Auth = { cookie: string; csrf: string };
type Rpc = (
  method: string,
  params?: object,
  auth?: Auth,
) => Promise<{
  result?: Loose;
  error?: { code: number; message: string };
}>;

async function boot(extra: RpcRegistry) {
  const base = await bootApp();
  const settings = new SettingsStore(base.db);
  const fetch = createApp(
    { db: base.db, config: loadConfig({ NODE_ENV: "test" }), settings, limiter: new MemoryRateLimiter() },
    { ...registry, ...extra },
  );
  const rpc: Rpc = async (method, params = {}, auth) => {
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

describe("landing.get / landing.save", () => {
  test("returns an empty default page, then persists validated sections", async () => {
    const { db, rpc, boss } = await boot(landingMethods);
    const initial = await rpc("landing.get", {}, boss);
    expect((initial.result as Loose).slug).toBe("home");
    expect((initial.result as Loose).sections).toEqual([]);
    const saved = await rpc(
      "landing.save",
      {
        slug: "home",
        title: "Beranda Alumni",
        sections: [
          { type: "hero", props: { heading: "Selamat datang", subheading: "Jaringan alumni" } },
          { type: "stats", props: { alumni: 12000, chapters: 34 } },
        ],
      },
      boss,
    );
    expect(saved.error).toBeUndefined();
    expect(((saved.result as Loose).sections as unknown[]).length).toBe(2);
    const reloaded = await rpc("landing.get", {}, boss);
    expect((reloaded.result as Loose).title).toBe("Beranda Alumni");
    await db.close();
  });

  test("rejects unknown section types, non-array payloads and bad prop shapes", async () => {
    const { db, rpc, boss } = await boot(landingMethods);
    const badType = await rpc(
      "landing.save",
      { slug: "home", title: "T", sections: [{ type: "carousel", props: {} }] },
      boss,
    );
    expect(badType.error?.code).toBe(-32602);
    const notArray = await rpc(
      "landing.save",
      { slug: "home", title: "T", sections: { type: "hero" } },
      boss,
    );
    expect(notArray.error?.code).toBe(-32602);
    const noProps = await rpc(
      "landing.save",
      { slug: "home", title: "T", sections: [{ type: "hero" }] },
      boss,
    );
    expect(noProps.error?.code).toBe(-32602);
    const badProp = await rpc(
      "landing.save",
      { slug: "home", title: "T", sections: [{ type: "hero", props: { heading: { nested: true } } }] },
      boss,
    );
    expect(badProp.error?.code).toBe(-32602);
    await db.close();
  });

  test("strips script and iframe markup from string props on save", async () => {
    const { db, rpc, boss } = await boot(landingMethods);
    const saved = await rpc(
      "landing.save",
      {
        slug: "home",
        title: "T",
        sections: [
          {
            type: "hero",
            props: {
              heading: 'Halo<script>alert("xss")</script> Alumni',
              subheading: '<iframe src="https://evil.example"></iframe>Selamat datang',
            },
          },
        ],
      },
      boss,
    );
    expect(saved.error).toBeUndefined();
    const props = ((saved.result as Loose).sections as Loose[])[0]?.props as Record<string, unknown>;
    expect(String(props.heading)).not.toContain("<script");
    expect(String(props.heading)).not.toContain("alert");
    expect(String(props.subheading)).not.toContain("<iframe");
    expect(String(props.heading)).toContain("Halo");
    expect(String(props.heading)).toContain("Alumni");
    await db.close();
  });
});

describe("landing.render", () => {
  test("resolves sections against the active theme without auth", async () => {
    const { db, rpc, boss } = await boot(landingMethods);
    await rpc(
      "landing.save",
      {
        slug: "home",
        title: "Beranda",
        sections: [{ type: "cta", props: { label: "Gabung", href: "/portal/register" } }],
      },
      boss,
    );
    const rendered = await rpc("landing.render", {});
    expect(rendered.error).toBeUndefined();
    expect((rendered.result as Loose).theme).toBe("default");
    expect((rendered.result as Loose).template).toBe("landing");
    expect(((rendered.result as Loose).sections as unknown[]).length).toBe(1);
    await db.close();
  });
});
