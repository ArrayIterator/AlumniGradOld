/** The complete JSON-RPC method table served at `/api/rpc`. */
import pkg from "../../../package.json";
import { method, type RpcRegistry } from "./core";
import { adminMethods } from "./methods/admin";
import { articleMethods } from "./methods/articles";
import { authMethods } from "./methods/auth";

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

/** All registered methods. */
export const registry: RpcRegistry = { ...systemMethods, ...authMethods, ...adminMethods, ...articleMethods };
