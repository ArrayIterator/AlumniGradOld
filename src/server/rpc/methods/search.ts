/** `search.global`: core cross-entity search over articles, events and jobs. */

import { translateModuleMessage } from "../../content/careers";
import { SEARCH_MAX_LIMIT, SEARCH_TYPES, type SearchType, searchGlobal } from "../../content/search";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { int, optStr, str } from "../params";

type P = Record<string, unknown>;

/** Search methods. */
export const searchMethods: RpcRegistry = {
  "search.global": method<P>({
    auth: "public",
    async handler(p, ctx) {
      const q = str(p, "q", 200);
      let types: SearchType[] | undefined;
      if (p.types !== undefined) {
        if (!Array.isArray(p.types) || p.types.length === 0) {
          throw new RpcError(
            RPC_ERRORS.invalidParams,
            await translateModuleMessage(ctx.db, "search.typesNotArray", ctx.site.defaultLocale),
            { field: "types" },
          );
        }
        const bad = p.types.some(
          (t) => typeof t !== "string" || !(SEARCH_TYPES as readonly string[]).includes(t),
        );
        if (bad) {
          throw new RpcError(
            RPC_ERRORS.invalidParams,
            await translateModuleMessage(ctx.db, "search.invalidTypes", ctx.site.defaultLocale, {
              types: SEARCH_TYPES.join(", "),
            }),
            { field: "types" },
          );
        }
        types = p.types as SearchType[];
      }
      return searchGlobal(
        ctx.db,
        q,
        types,
        int(p, "limit", 1, SEARCH_MAX_LIMIT, 20),
        optStr(p, "cursor", 512),
        ctx.site.defaultLocale,
      );
    },
  }),
};
