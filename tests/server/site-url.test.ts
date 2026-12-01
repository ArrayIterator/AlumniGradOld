/**
 * Automatic site URL: with no `site_url` configured the site is global — it
 * serves on whatever domain a request arrives on, with no redirect and no
 * canonical-host enforcement. Only an explicitly configured `site_url` pins
 * the site to one domain (the existing `force_redirect` behaviour, with the
 * change-confirmation flow).
 *
 * These tests drive real HTTP requests through `createApp` (via `bootApp`),
 * with different Host headers — they do not assert on settings strings.
 * Each test boots its own fresh in-memory database so configuring the site
 * in one test cannot leak into another.
 */
import { describe, expect, test } from "bun:test";
import { bootApp, SITE } from "./helpers";

const VERCEL_HOST = "https://alumnigrad.vercel.app";
const OTHER_HOST = "https://other.example.org";

describe("unconfigured site_url is global", () => {
  test("serves the same page on different hosts with no redirect", async () => {
    const app = await bootApp();
    // A fresh seed has no site_url row: the default is empty (unconfigured).
    expect((await app.settings.get()).siteUrl).toBe("");
    const bodies: string[] = [];
    for (const host of [VERCEL_HOST, OTHER_HOST]) {
      const res = await app.fetch(new Request(`${host}/`));
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      const html = await res.text();
      // The page's canonical URL follows the request host, not a pinned domain.
      expect(html).toContain(`<link rel="canonical" href="${host}/">`);
      expect(html).not.toContain("alumni.owlgraduation.example");
      bodies.push(html);
    }
    // Same content on both hosts (modulo the per-response CSP nonce).
    const normalize = (html: string) => html.replaceAll(/nonce="[^"]*"/g, 'nonce=""');
    const normalized = bodies.map((html) =>
      normalize(html.replaceAll("other.example.org", "alumnigrad.vercel.app")),
    );
    expect(normalized).toHaveLength(2);
    expect(normalized[1]).toBe(normalized[0]);
  });

  test("RPC accepts the request's own origin when unconfigured", async () => {
    const app = await bootApp();
    const call = (origin: string) =>
      app.fetch(
        new Request(`${VERCEL_HOST}/api/rpc`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "system.ping", params: {} }),
        }),
      );
    expect((await call(VERCEL_HOST)).status).toBe(200);
    // A foreign origin is still rejected.
    expect((await call("https://evil.example")).status).toBe(403);
  });
});

describe("explicitly configured site_url pins the domain", () => {
  test("force_redirect sends foreign hosts to the configured origin", async () => {
    const app = await bootApp();
    await app.settings.update({ siteUrl: SITE, hostMode: "force_redirect" }, null);
    const res = await app.fetch(new Request("http://127.0.0.1:3000/archive?page=2"));
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`${SITE}/archive?page=2`);
    // The configured host itself serves normally.
    expect((await app.fetch(new Request(`${SITE}/`))).status).toBe(200);
  });

  test("allow_any with a configured site_url does not redirect", async () => {
    const app = await bootApp();
    await app.settings.update({ siteUrl: SITE, hostMode: "allow_any" }, null);
    expect((await app.fetch(new Request("http://127.0.0.1:3000/"))).status).toBe(200);
  });
});
