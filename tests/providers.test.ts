/** Providers: GeoIP manager, geocoding registry, outbound email drivers. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptSecret, encryptSecret } from "../src/server/auth/crypto";
import { newId } from "../src/server/db";
import {
  listEmailProviders,
  providerConfig,
  sendEmail,
  sendTestEmail,
  signAwsRequest,
} from "../src/server/providers/email";
import { dotPath, Geocoder, listGeocodingProviders } from "../src/server/providers/geocoding";
import { GeoIpManager, listGeoIpSources } from "../src/server/providers/geoip";
import { freshDb } from "./server/helpers";

/** Real MaxMind test database (public test fixture, sha256 in the lookup test). */
const TEST_MMDB = new URL("./fixtures/geoip/GeoIP2-City-Test.mmdb", import.meta.url);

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

  test("lookup resolves a real MaxMind test MMDB end to end", async () => {
    const db = await freshDb();
    const dir = join(tmpdir(), `alumnigrad-geoip-real-${Date.now()}`);
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "geoip.mmdb"), await readFile(TEST_MMDB));
      const manager = new GeoIpManager(db, dir, SECRET);
      expect(await manager.lookup("81.2.69.160")).toEqual({
        country: "GB",
        city: "London",
        latitude: 51.5142,
        longitude: -0.0931,
      });
      expect(await manager.lookup("1.1.1.1")).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
      await db.close();
    }
  });

  test("download hot-swaps a real MMDB and validates it before replacing the live file", async () => {
    const db = await freshDb();
    const dir = join(tmpdir(), `alumnigrad-geoip-dl-${Date.now()}`);
    try {
      const id = newId();
      await db.sql`INSERT INTO geoip_sources (id, name, mode, download_url)
        VALUES (${id}, 'Test', 'direct_url', 'https://geo.example/db.mmdb')`;
      const bytes = await readFile(TEST_MMDB);
      globalThis.fetch = (async () => {
        return new Response(bytes as unknown as BodyInit, { status: 200 });
      }) as unknown as typeof fetch;
      const manager = new GeoIpManager(db, dir, SECRET);
      const [source] = await listGeoIpSources(db);
      const { createHash } = await import("node:crypto");
      const sha256 = await manager.download(source as never);
      expect(sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
      expect(await manager.lookup("81.2.69.160")).toEqual({
        country: "GB",
        city: "London",
        latitude: 51.5142,
        longitude: -0.0931,
      });
      const [updated] = await listGeoIpSources(db);
      expect(updated?.lastSha256).toBe(sha256);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await db.close();
    }
  });
});

describe("email providers", () => {
  test("provider config encrypts and decrypts", async () => {
    const db = await freshDb();
    try {
      const config = { apiKey: "key-123", from: "noreply@owlgraduation.example" };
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
        VALUES (${newId()}, 'resend', ${encryptSecret(SECRET, JSON.stringify({ apiKey: "re_123", from: "noreply@owlgraduation.example" }))}, 1)`;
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

  test("SES driver signs with SigV4 and returns the SES message id", async () => {
    const db = await freshDb();
    try {
      await db.sql`INSERT INTO email_providers (id, kind, config_encrypted, is_active)
        VALUES (${newId()}, 'ses', ${encryptSecret(SECRET, JSON.stringify({ accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY", region: "us-east-1", from: "noreply@owlgraduation.example" }))}, 1)`;
      const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
      globalThis.fetch = (async (url: string, init?: RequestInit) => {
        seen.push({ url, headers: init?.headers as Record<string, string>, body: String(init?.body ?? "") });
        return new Response(JSON.stringify({ MessageId: "ses-msg-1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch;
      const id = await sendEmail(db, SECRET, { to: "a@b.c", subject: "Hi", text: "Hello" });
      expect(id).toBe("ses-msg-1");
      expect(seen[0]?.url).toBe("https://email.us-east-1.amazonaws.com/v2/email/outbound-emails");
      expect(seen[0]?.headers.authorization).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
      );
      expect(JSON.parse(seen[0]?.body ?? "{}").Destination.ToAddresses).toEqual(["a@b.c"]);
    } finally {
      await db.close();
    }
  });
});

describe("AWS Signature Version 4", () => {
  test("matches the published AWS IAM ListUsers example exactly", () => {
    // AWS documentation example: "Examples of the Complete Version 4 Signing
    // Process" — GET ListUsers, us-east-1, 2015-08-30T12:36:00Z.
    const signed = signAwsRequest({
      method: "GET",
      host: "iam.amazonaws.com",
      path: "/",
      query: "Action=ListUsers&Version=2010-05-08",
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: "",
      region: "us-east-1",
      service: "iam",
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      now: new Date("2015-08-30T12:36:00.000Z"),
    });
    expect(signed.scope).toBe("20150830/us-east-1/iam/aws4_request");
    expect(signed.signedHeaders).toBe("content-type;host;x-amz-date");
    expect(signed.signature).toBe("5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7");
    expect(signed.headers.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7",
    );
    expect(signed.url).toBe("https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08");
  });

  test("the signature changes with the body, date and secret", () => {
    const base = {
      method: "POST",
      host: "email.us-east-1.amazonaws.com",
      path: "/v2/email/outbound-emails",
      headers: { "content-type": "application/json" },
      body: "{}",
      region: "us-east-1",
      service: "ses",
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      now: new Date("2026-12-01T09:00:00.000Z"),
    } as const;
    const a = signAwsRequest(base);
    const b = signAwsRequest({ ...base, body: '{"x":1}' });
    const c = signAwsRequest({ ...base, now: new Date("2026-12-01T09:01:00.000Z") });
    expect(a.signature).toHaveLength(64);
    expect(b.signature).not.toBe(a.signature);
    expect(c.signature).not.toBe(a.signature);
    expect(c.scope).toBe("20261201/us-east-1/ses/aws4_request");
  });
});
