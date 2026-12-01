/** `analytics.*`: core first-party analytics — daily metrics, overview counts, CSV export. */
import { dailyMetrics, exportAnalyticsCsv, overviewCounts, parseReportDate } from "../../content/analytics";
import { method, type RpcRegistry } from "../core";
import { optStr } from "../params";

type P = Record<string, unknown>;

/** Analytics methods. */
export const analyticsMethods: RpcRegistry = {
  "analytics.daily": method<P>({
    auth: "users",
    grant: "analytics:read",
    async handler(p, ctx) {
      const from = await parseReportDate(ctx.db, optStr(p, "from", 10), "from", ctx.site.defaultLocale);
      const to = await parseReportDate(ctx.db, optStr(p, "to", 10), "to", ctx.site.defaultLocale);
      return dailyMetrics(ctx.db, from, to, optStr(p, "metric", 64) ?? undefined, ctx.site.defaultLocale);
    },
  }),

  "analytics.overview": method<P>({
    auth: "users",
    grant: "analytics:read",
    async handler(_p, ctx) {
      return overviewCounts(ctx.db);
    },
  }),

  "analytics.export": method<P>({
    auth: "users",
    grant: "analytics:export",
    async handler(p, ctx) {
      const from = await parseReportDate(ctx.db, optStr(p, "from", 10), "from", ctx.site.defaultLocale);
      const to = await parseReportDate(ctx.db, optStr(p, "to", 10), "to", ctx.site.defaultLocale);
      return exportAnalyticsCsv(ctx.db, from, to);
    },
  }),
};
