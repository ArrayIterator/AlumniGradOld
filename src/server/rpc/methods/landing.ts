/** `landing.*`: core landing page builder — section JSON schema rendered via the active theme. */
import { audit } from "../../audit";
import { getLandingPage, renderLandingPage, saveLandingPage } from "../../content/landing";
import { method, type RpcRegistry } from "../core";
import { slug, str } from "../params";

type P = Record<string, unknown>;

/** Landing builder methods. */
export const landingMethods: RpcRegistry = {
  "landing.get": method<P>({
    auth: "users",
    grant: "landing:read",
    async handler(_p, ctx) {
      return getLandingPage(ctx.db);
    },
  }),

  "landing.save": method<P>({
    auth: "users",
    grant: "landing:update",
    async handler(p, ctx) {
      const actor = ctx.session?.ownerId ?? "";
      const before = await getLandingPage(ctx.db);
      const saved = await saveLandingPage(
        ctx.db,
        { slug: slug(p, "slug"), title: str(p, "title", 255), sections: p.sections },
        actor,
        ctx.site.defaultLocale,
      );
      await audit(ctx.db, {
        actorUserId: actor,
        action: "landing.save",
        resourceType: "landing",
        resourceId: saved.slug,
        before: { sections: before.sections.length },
        after: { sections: saved.sections.length },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return saved;
    },
  }),

  "landing.render": method<P>({
    auth: "public",
    async handler(_p, ctx) {
      return renderLandingPage(ctx.db, ctx.site.activeTheme);
    },
  }),
};
