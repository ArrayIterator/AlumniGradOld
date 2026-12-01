/**
 * GeoIP MMDB provider manager (SKILL §6).
 *
 * Providers are rows in `geoip_sources` (`direct_url` or `api` mode, with optional
 * auth headers / query params stored encrypted). Downloads are atomic: the new
 * `.mmdb` is written to a temp file, validated by opening it with `maxmind`, and
 * only then swapped into place, so a failed download can never corrupt the live
 * database. Lookups return `{ country, city, latitude, longitude }` or `null`
 * when no database is loaded or the IP is not in it.
 */
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as maxmind from "maxmind";
import { decryptSecret } from "../auth/crypto";
import type { Db } from "../db";
import { toDbTime } from "../db";

/** One `geoip_sources` row. */
export interface GeoIpSource {
  id: string;
  name: string;
  mode: "api" | "direct_url";
  downloadUrl: string;
  credentialsEncrypted: string | null;
  schedule: "daily" | "weekly" | "monthly" | "manual";
  lastSha256: string | null;
}

/** Loads all GeoIP sources. */
export async function listGeoIpSources(db: Db): Promise<GeoIpSource[]> {
  const rows: Record<string, unknown>[] = await db.sql`SELECT * FROM geoip_sources ORDER BY name`;
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    mode: r.mode as "api" | "direct_url",
    downloadUrl: String(r.download_url),
    credentialsEncrypted: (r.credentials_encrypted as string | null) ?? null,
    schedule: r.schedule as GeoIpSource["schedule"],
    lastSha256: (r.last_sha256 as string | null) ?? null,
  }));
}

/** GeoIP lookup result. */
export interface GeoIpResult {
  country: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
}

/** A loaded MMDB reader (kept in memory after the first lookup). */
export class GeoIpManager {
  #reader: maxmind.Reader<maxmind.Response> | null = null;

  /**
   * @param db - database holding the provider rows.
   * @param dataDir - directory holding the live `geoip.mmdb` file.
   * @param appSecret - decrypts provider credentials.
   */
  constructor(
    private readonly db: Db,
    private readonly dataDir: string,
    private readonly appSecret: string,
  ) {}

  /** Path of the live database file. */
  get livePath(): string {
    return join(this.dataDir, "geoip.mmdb");
  }

  /** Loads (or reloads) the live database, if one exists. */
  async load(): Promise<boolean> {
    try {
      this.#reader = await maxmind.open(this.livePath);
      return true;
    } catch {
      this.#reader = null;
      return false;
    }
  }

  /**
   * Downloads a provider's database and hot-swaps it in atomically.
   * @returns the SHA-256 of the downloaded file.
   * @throws when the download fails or the file is not a valid MMDB.
   */
  async download(source: GeoIpSource): Promise<string> {
    const headers: Record<string, string> = {};
    if (source.credentialsEncrypted) {
      const credentials = JSON.parse(decryptSecret(this.appSecret, source.credentialsEncrypted)) as Record<
        string,
        string
      >;
      for (const [key, value] of Object.entries(credentials)) {
        headers[key] = value;
      }
    }
    const res = await fetch(source.downloadUrl, { headers });
    if (!res.ok) {
      throw new Error(`GeoIP download failed: ${res.status} ${res.statusText}`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { createHash } = await import("node:crypto");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await mkdir(this.dataDir, { recursive: true });
    const tempPath = join(this.dataDir, `geoip-${Date.now()}.tmp.mmdb`);
    try {
      await writeFile(tempPath, bytes);
      await maxmind.open(tempPath); // throws when the file is not a valid MMDB
      await rename(tempPath, this.livePath);
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }
    await this.db
      .sql`UPDATE geoip_sources SET last_sha256 = ${sha256}, last_updated_at = ${toDbTime(new Date())}
      WHERE id = ${source.id}`;
    this.#reader = null;
    await this.load();
    return sha256;
  }

  /**
   * Looks an IP up in the loaded database.
   * @returns the location, or `null` when no database is loaded or the IP is unknown.
   */
  async lookup(ip: string): Promise<GeoIpResult | null> {
    if (!this.#reader) {
      if (!(await this.load())) {
        return null;
      }
    }
    const record = this.#reader?.get(ip) as
      | {
          country?: { iso_code?: string };
          city?: { names?: { en?: string } };
          location?: { latitude?: number; longitude?: number };
        }
      | null
      | undefined;
    if (!record) {
      return null;
    }
    return {
      country: record.country?.iso_code ?? null,
      city: record.city?.names?.en ?? null,
      latitude: record.location?.latitude ?? null,
      longitude: record.location?.longitude ?? null,
    };
  }
}
