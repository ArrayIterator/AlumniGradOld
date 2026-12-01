/** The complete JSON-RPC method table served at `/api/rpc`. */
import pkg from "../../../package.json";
import { method, type RpcRegistry } from "./core";
import { adminMethods } from "./methods/admin";
import { agendaMethods } from "./methods/agenda";
import { analyticsMethods } from "./methods/analytics";
import { articleMethods } from "./methods/articles";
import { authMethods } from "./methods/auth";
import { campaignMethods } from "./methods/campaigns";
import { careerMethods } from "./methods/careers";
import { certificateMethods } from "./methods/certificates";
import { commerceMethods } from "./methods/commerce";
import { eventMethods } from "./methods/events";
import { forumMethods } from "./methods/forum";
import { i18nMethods } from "./methods/i18n";
import { landingMethods } from "./methods/landing";
import { mcpMethods } from "./methods/mcp";
import { mediaMethods } from "./methods/media";
import { mfaMethods } from "./methods/mfa";
import { newsletterMethods } from "./methods/newsletter";
import { oauthMethods } from "./methods/oauth";
import { providerMethods } from "./methods/providers";
import { searchMethods } from "./methods/search";
import { supportMethods } from "./methods/support";
import { usersMethods } from "./methods/users";

const systemMethods: RpcRegistry = {
  "system.ping": method({
    auth: "public",
    handler: async () => ({ pong: true, time: new Date().toISOString() }),
  }),
  "system.info": method({
    auth: "public",
    async handler(_p, ctx) {
      return {
        name: ctx.site.siteName,
        version: pkg.version,
        buildId: ctx.config.buildId,
        panelSlug: ctx.site.panelSlug,
        themePolicy: ctx.site.themePolicy,
        modules: await ctx.settings.modules(),
      };
    },
  }),
};

/**
 * All registered methods.
 *
 * Note: the former `discovery.ts` shim is intentionally not registered — its
 * three methods have richer canonical implementations: `search.global` in
 * `search.ts` (cursor + types + i18n errors), `media.list` in `media.ts`
 * (plus `media.sign`/`media.delete`), and `agenda.upcoming` in `agenda.ts`
 * (timezone-aware, kind filter). Registering both would silently shadow one.
 */
export const registry: RpcRegistry = {
  ...systemMethods,
  ...authMethods,
  ...mfaMethods,
  ...oauthMethods,
  ...adminMethods,
  ...articleMethods,
  ...usersMethods,
  ...i18nMethods,
  ...mediaMethods,
  ...forumMethods,
  ...agendaMethods,
  ...eventMethods,
  ...certificateMethods,
  ...supportMethods,
  ...commerceMethods,
  ...careerMethods,
  ...campaignMethods,
  ...newsletterMethods,
  ...landingMethods,
  ...analyticsMethods,
  ...searchMethods,
  ...mcpMethods,
  ...providerMethods,
};
