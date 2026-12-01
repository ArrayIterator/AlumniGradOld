/**
 * Geocoding provider registry (SKILL §6).
 *
 * Built-in presets: Nominatim Public (no key, enforced `User-Agent` and a 1 request /
 * second throttle), Nominatim Key / Self-Hosted, Google Maps, Mapbox, and a Custom
 * provider with a configurable URL template, headers and JSON dot-path parsers for
 * latitude / longitude / display name. Providers are rows in `geocoding_providers`;
 * only one may be active at a time (the first active row wins).
 */
import type { Db } from "../db";

/** Provider presets. */
export const GEOCODING_PRESETS = [
  "nominatim_public",
  "nominatim_self",
  "google",
  "mapbox",
  "custom",
] as const;
/** Preset name. */
export type GeocodingPreset = (typeof GEOCODING_PRESETS)[number];

/** One `geocoding_providers` row. */
export interface GeocodingProvider {
  id: string;
  preset: GeocodingPreset;
  endpoint: string | null;
  apiKeyEncrypted: string | null;
  latPath: string | null;
  lngPath: string | null;
  isActive: boolean;
}

/** Loads all geocoding providers. */
export async function listGeocodingProviders(db: Db): Promise<GeocodingProvider[]> {
  const rows: Record<string, unknown>[] = await db.sql`SELECT * FROM geocoding_providers ORDER BY preset`;
  return rows.map((r) => ({
    id: String(r.id),
    preset: r.preset as GeocodingPreset,
    endpoint: (r.endpoint as string | null) ?? null,
    apiKeyEncrypted: (r.api_key_encrypted as string | null) ?? null,
    latPath: (r.lat_path as string | null) ?? null,
    lngPath: (r.lng_path as string | null) ?? null,
    isActive: Number(r.is_active) === 1,
  }));
}

/** A geocoding result. */
export interface GeocodeResult {
  lat: number;
  lng: number;
  displayName: string;
}

/** Reads a dotted path (`a.b.0.c`) out of a JSON value. */
export function dotPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const part of path.split(".")) {
    if (current === null || typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** Default `User-Agent` for the public Nominatim endpoint (required by its usage policy). */
export const NOMINATIM_USER_AGENT = "AlumniGrad/0.1 (https://alumnigrad.example)";
/** Minimum gap between Nominatim Public requests (1 request / second). */
export const NOMINATIM_MIN_INTERVAL_MS = 1000;

/** Throttled, preset-aware geocoder. */
export class Geocoder {
  #lastCall = 0;
  #now: () => number;

  /** @param now - clock (injectable for tests). */
  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /**
   * Geocodes a query with the active provider.
   * @param decrypt - decrypts the provider's API key (`api_key_encrypted`).
   * @returns the best match, or `null` when the provider returns no result.
   * @throws when no provider is active or the provider request fails.
   */
  async geocode(
    db: Db,
    query: string,
    decrypt: (ciphertext: string) => string,
  ): Promise<GeocodeResult | null> {
    const providers = await listGeocodingProviders(db);
    const provider = providers.find((p) => p.isActive);
    if (!provider) {
      throw new Error("No active geocoding provider.");
    }
    const apiKey = provider.apiKeyEncrypted ? decrypt(provider.apiKeyEncrypted) : null;
    if (provider.preset === "nominatim_public") {
      await this.#throttleNominatim();
    }
    const { url, headers } = this.#buildRequest(provider, query, apiKey);
    const res = await fetch(url, { headers });
    if (!res.ok) {
      throw new Error(`Geocoding failed: ${res.status} ${res.statusText}`);
    }
    const body = (await res.json()) as unknown;
    return this.#parseResult(provider, body);
  }

  async #throttleNominatim(): Promise<void> {
    const wait = NOMINATIM_MIN_INTERVAL_MS - (this.#now() - this.#lastCall);
    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    this.#lastCall = this.#now();
  }

  #buildRequest(
    provider: GeocodingProvider,
    query: string,
    apiKey: string | null,
  ): { url: string; headers: Record<string, string> } {
    const encoded = encodeURIComponent(query);
    switch (provider.preset) {
      case "nominatim_public":
        return {
          url: `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encoded}`,
          headers: { "user-agent": NOMINATIM_USER_AGENT },
        };
      case "nominatim_self":
        return {
          url: `${provider.endpoint ?? "https://nominatim.openstreetmap.org"}/search?format=json&limit=1&q=${encoded}`,
          headers: { "user-agent": NOMINATIM_USER_AGENT },
        };
      case "google":
        return {
          url: `https://maps.googleapis.com/maps/api/geocode/json?address=${encoded}&key=${apiKey ?? ""}`,
          headers: {},
        };
      case "mapbox":
        return {
          url: `https://api.mapbox.com/geocoding/v5/mapbox.places/${encoded}.json?limit=1&access_token=${apiKey ?? ""}`,
          headers: {},
        };
      default: {
        const template = provider.endpoint ?? "";
        if (!template.includes("{q}")) {
          throw new Error("Custom geocoding provider needs a {q} URL template.");
        }
        return { url: template.replaceAll("{q}", encoded), headers: {} };
      }
    }
  }

  #parseResult(provider: GeocodingProvider, body: unknown): GeocodeResult | null {
    if (provider.preset === "nominatim_public" || provider.preset === "nominatim_self") {
      const first = (body as { lat?: string; lon?: string; display_name?: string }[])[0];
      if (!first) {
        return null;
      }
      return { lat: Number(first.lat), lng: Number(first.lon), displayName: first.display_name ?? "" };
    }
    if (provider.preset === "google") {
      const first = (
        body as {
          results?: {
            geometry?: { location?: { lat?: number; lng?: number } };
            formatted_address?: string;
          }[];
        }
      ).results?.[0];
      if (!first?.geometry?.location) {
        return null;
      }
      return {
        lat: first.geometry.location.lat ?? 0,
        lng: first.geometry.location.lng ?? 0,
        displayName: first.formatted_address ?? "",
      };
    }
    if (provider.preset === "mapbox") {
      const first = (body as { features?: { center?: [number, number]; place_name?: string }[] })
        .features?.[0];
      if (!first?.center) {
        return null;
      }
      return { lat: first.center[1] ?? 0, lng: first.center[0] ?? 0, displayName: first.place_name ?? "" };
    }
    const lat = Number(dotPath(body, provider.latPath ?? "lat"));
    const lng = Number(dotPath(body, provider.lngPath ?? "lng"));
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      return null;
    }
    const displayName = dotPath(body, "display_name") ?? dotPath(body, "name");
    return { lat, lng, displayName: typeof displayName === "string" ? displayName : "" };
  }
}
