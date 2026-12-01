/** Providers: GeoIP manager, geocoding registry, outbound email drivers. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { decryptSecret, encryptSecret } from "../src/server/auth/crypto";
import { newId } from "../src/server/db";
import { listEmailProviders, providerConfig, sendEmail, sendTestEmail } from "../src/server/providers/email";
import { dotPath, Geocoder, listGeocodingProviders } from "../src/server/providers/geocoding";
import { GeoIpManager, listGeoIpSources } from "../src/server/providers/geoip";
import { freshDb } from "./server/helpers";

const SECRET = "test-app-secret-that-is-long-enough-1234";
const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = originalFetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("geocoding registry", () => {
  test("dotPath reads nested JSON paths", () => {
    expect(dotPath({ a: { b: [{ c: 42 }] } }, "a.b.0.c")).toBe(42);
    expect(dotPath({ a: 1 }, "a.b")).toBeUndefined();
    expect(dotPath(null, "a")).toBeUndefined();
  });

  test("Nominatim public parses the first result and sends the required User-Agent", async () => {
    const db = await freshDb();
    try {
      await db.sql`INSERT INTO geocoding_providers (id, preset, is_active)
        VALUES (${newId()}, 'nominatim_public', 1)`;
      const seen: { url: string; headers: Record<string, string> }[] = [];
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        seen.push({ url, headers: init?.headers as Record<string, string> });
        return new Response(
          JSON.stringify([{ lat: "-6.2088", lon: "106.8456", display_name: "Jakarta, Indonesia" }]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof fetch;
      const result = await new Geocoder().geocode(db, "Jakarta", (c) => decryptSecret(SECRET, c));
      expect(result).toEqual({ lat: -6.2088, lng: 106.8456, displayName: "Jakarta, Indonesia" });
      expect(seen[0]?.url).toContain("nominatim.openstreetmap.org/search");
      expect(seen[0]?.headers["user-agent"]).toContain("AlumniGrad");
    } finally {
      await db.close();
    }
  });

  test("custom providers use URL templates and dot-path parsers", async () => {
    const db = await freshDb();
    try {
      await db.sql`INSERT INTO geocoding_providers (id, preset, endpoint, lat_path, lng_path, is_active)
        VALUES (${newId()}, 'custom', 'https://geo.example/search?q={q}', 'data.lat', 'data.lng', 1)`;
      globalThis.fetch = (async () => {
        return new Response(JSON.stringify({ data: { lat: 1.5, lng: 2.5 }, display_name: "Somewhere" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch;
      const result = await new Geocoder().geocode(db, "Somewhere", (c) => decryptSecret(SECRET, c));
      expect(result).toEqual({ lat: 1.5, lng: 2.5, displayName: "Somewhere" });
      expect((await listGeocodingProviders(db)).map((p) => p.preset)).toContain("custom");
    } finally {
      await db.close();
    }
  });

  test("geocode throws when no provider is active", async () => {
    const db = await freshDb();
    try {
      await expect(new Geocoder().geocode(db, "Jakarta", (c) => decryptSecret(SECRET, c))).rejects.toThrow(
        "No active geocoding provider",
      );
    } finally {
      await db.close();
    }
  });
});

describe("GeoIP manager", () => {
  test("lookup returns null when no database is loaded", async () => {
    const db = await freshDb();
    try {
      const manager = new GeoIpManager(db, "/tmp/alumnigrad-geoip-nonexistent", SECRET);
      expect(await manager.lookup("8.8.8.8")).toBeNull();
      expect(await listGeoIpSources(db)).toEqual([]);
    } finally {
      await db.close();
    }
  });

  test("download rejects an invalid MMDB file without touching the live database", async () => {
    const db = await freshDb();
    try {
      const id = newId();
      await db.sql`INSERT INTO geoip_sources (id, name, mode, download_url)
        VALUES (${id}, 'Test', 'direct_url', 'https://geo.example/db.mmdb')`;
      globalThis.fetch = (async () => {
        return new Response("not-an-mmdb", { status: 200 });
      }) as unknown as typeof fetch;
      const manager = new GeoIpManager(db, "/tmp/alumnigrad-geoip-test", SECRET);
      const [source] = await listGeoIpSources(db);
      await expect(manager.download(source as never)).rejects.toThrow();
      expect(await manager.lookup("8.8.8.8")).toBeNull();
    } finally {
      await db.close();
    }
  });
});

describe("email providers", () => {
  test("provider config encrypts and decrypts", async () => {
    const db = await freshDb();
    try {
      const config = { apiKey: "key-123", from: "noreply@nit.ac.id" };
      await db.sql`INSERT INTO email_providers (id, kind, config_encrypted, is_active)
        VALUES (${newId()}, 'resend', ${encryptSecret(SECRET, JSON.stringify(config))}, 1)`;
      const [provider] = await listEmailProviders(db);
      expect(provider?.kind).toBe("resend");
      expect(providerConfig<typeof config>(provider as never, SECRET)).toEqual(config);
    } finally {
      await db.close();
    }
  });

  test("sendEmail throws when no provider is active", async () => {
    const db = await freshDb();
    try {
      await expect(sendEmail(db, SECRET, { to: "a@b.c", subject: "Hi", text: "Hello" })).rejects.toThrow(
        "No active email provider",
      );
      await expect(sendTestEmail(db, SECRET, "a@b.c")).rejects.toThrow("No active email provider");
    } finally {
      await db.close();
    }
  });

  test("Resend driver posts to the API and returns the message id", async () => {
    const db = await freshDb();
    try {
      await db.sql`INSERT INTO email_providers (id, kind, config_encrypted, is_active)
        VALUES (${newId()}, 'resend', ${encryptSecret(SECRET, JSON.stringify({ apiKey: "re_123", from: "noreply@nit.ac.id" }))}, 1)`;
      const seen: { url: string; body: string }[] = [];
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        seen.push({ url, body: String(init?.body ?? "") });
        return new Response(JSON.stringify({ id: "msg-1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch;
      const id = await sendEmail(db, SECRET, { to: "a@b.c", subject: "Hi", text: "Hello" });
      expect(id).toBe("msg-1");
      expect(seen[0]?.url).toBe("https://api.resend.com/emails");
      expect(JSON.parse(seen[0]?.body ?? "{}").to).toBe("a@b.c");
    } finally {
      await db.close();
    }
  });
});
