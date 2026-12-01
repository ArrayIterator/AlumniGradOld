/** `provider.*`: GeoIP, geocoding and outbound-email provider administration and test endpoints. */
import { decryptSecret, encryptSecret } from "../../auth/crypto";
import { listEmailProviders, sendTestEmail } from "../../providers/email";
import { Geocoder, listGeocodingProviders } from "../../providers/geocoding";
import { GeoIpManager, listGeoIpSources } from "../../providers/geoip";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { email, str } from "../params";

type P = Record<string, unknown>;

/** Provider methods (superadmin settings scope). */
export const providerMethods: RpcRegistry = {
  "provider.list": method<P>({
    auth: "users",
    grant: "settings:read",
    async handler(_p, ctx) {
      return {
        geoip: await listGeoIpSources(ctx.db),
        geocoding: await listGeocodingProviders(ctx.db),
        email: (await listEmailProviders(ctx.db)).map((p) => ({
          id: p.id,
          kind: p.kind,
          isActive: p.isActive,
        })),
      };
    },
  }),

  "provider.geocode": method<P>({
    auth: "users",
    grant: "settings:read",
    async handler(p, ctx) {
      const query = str(p, "query", 500);
      const geocoder = new Geocoder();
      const result = await geocoder.geocode(ctx.db, query, (ciphertext) =>
        decryptSecret(ctx.config.appSecret, ciphertext),
      );
      return result ?? { lat: null, lng: null, displayName: null };
    },
  }),

  "provider.geoipDownload": method<P>({
    auth: "users",
    grant: "settings:update",
    async handler(p, ctx) {
      const sources = await listGeoIpSources(ctx.db);
      const source = sources.find((s) => s.id === str(p, "id", 36));
      if (!source) {
        throw new RpcError(RPC_ERRORS.notFound, "GeoIP source not found");
      }
      const manager = new GeoIpManager(ctx.db, "storage/geoip", ctx.config.appSecret);
      const sha256 = await manager.download(source);
      return { ok: true, sha256 };
    },
  }),

  "provider.geoipLookup": method<P>({
    auth: "users",
    grant: "settings:read",
    async handler(p, ctx) {
      const manager = new GeoIpManager(ctx.db, "storage/geoip", ctx.config.appSecret);
      const result = await manager.lookup(str(p, "ip", 45));
      return result ?? { country: null, city: null, latitude: null, longitude: null };
    },
  }),

  "provider.testEmail": method<P>({
    auth: "users",
    grant: "settings:update",
    async handler(p, ctx) {
      const messageId = await sendTestEmail(ctx.db, ctx.config.appSecret, email(p, "to"));
      return { ok: true, messageId };
    },
  }),

  "provider.encryptConfig": method<P>({
    auth: "users",
    grant: "settings:update",
    async handler(p, ctx) {
      // Helper for the panel: encrypts a provider JSON config for storage in `*_encrypted`.
      const json = str(p, "config", 8000);
      JSON.parse(json);
      return { encrypted: encryptSecret(ctx.config.appSecret, json) };
    },
  }),
};
