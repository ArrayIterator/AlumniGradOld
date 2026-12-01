/** `newsletter.*`: core email newsletter system — segmentation, queue dispatch, tracking. */
import { audit } from "../../audit";
import { translateModuleMessage } from "../../content/careers";
import {
  createNewsletter,
  getNewsletter,
  listNewsletters,
  NEWSLETTER_SEGMENTS,
  sendNewsletter,
  trackClick,
  trackOpen,
} from "../../content/newsletter";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { bool, oneOf, optStr, paging, str } from "../params";

type P = Record<string, unknown>;

/** Newsletter methods. */
export const newsletterMethods: RpcRegistry = {
  "newsletter.list": method<P>({
    auth: "users",
    grant: "newsletter:read",
    async handler(p, ctx) {
      const { limit, offset } = paging(p);
      return listNewsletters(ctx.db, limit, offset);
    },
  }),

  "newsletter.create": method<P>({
    auth: "users",
    grant: "newsletter:create",
    async handler(p, ctx) {
      const actor = ctx.session?.ownerId ?? "";
      const scheduledAt = optStr(p, "scheduledAt", 40);
      if (scheduledAt !== null && Number.isNaN(Date.parse(scheduledAt))) {
        throw new RpcError(
          RPC_ERRORS.invalidParams,
          await translateModuleMessage(ctx.db, "newsletter.invalidScheduledAt", ctx.site.defaultLocale),
          { field: "scheduledAt" },
        );
      }
      const newsletter = await createNewsletter(
        ctx.db,
        {
          subject: str(p, "subject", 255),
          segment: oneOf(p, "segment", NEWSLETTER_SEGMENTS),
          body: str(p, "body", 1_000_000, 0),
          scheduledAt,
        },
        ctx.site.defaultLocale,
      );
      await audit(ctx.db, {
        actorUserId: actor,
        action: "newsletter.create",
        resourceType: "newsletter",
        resourceId: newsletter.id,
        after: { subject: newsletter.subject, segment: newsletter.segment, status: newsletter.status },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return newsletter;
    },
  }),

  "newsletter.send": method<P>({
    auth: "users",
    grant: "newsletter:send",
    async handler(p, ctx) {
      const actor = ctx.session?.ownerId ?? "";
      const dryRun = bool(p, "dryRun", false);
      const before = await getNewsletter(ctx.db, str(p, "id", 36));
      const sent = await sendNewsletter(ctx.db, str(p, "id", 36), ctx.site.defaultLocale, {
        appSecret: ctx.config.appSecret,
        dryRun,
      });
      if (!dryRun) {
        await audit(ctx.db, {
          actorUserId: actor,
          action: "newsletter.send",
          resourceType: "newsletter",
          resourceId: sent.id,
          before: before ? { status: before.status } : undefined,
          after: {
            status: sent.status,
            recipientCount: sent.recipientCount,
            deliveredCount: sent.deliveredCount,
            failedCount: sent.failedCount,
          },
          correlationId: ctx.correlationId,
          ip: ctx.ip,
        });
      }
      return sent;
    },
  }),

  "newsletter.trackOpen": method<P>({
    auth: "public",
    async handler(p, ctx) {
      return trackOpen(
        ctx.db,
        str(p, "newsletterId", 36),
        str(p, "subscriber", 254),
        ctx.correlationId,
        ctx.ip,
        ctx.site.defaultLocale,
      );
    },
  }),

  "newsletter.trackClick": method<P>({
    auth: "public",
    async handler(p, ctx) {
      return trackClick(
        ctx.db,
        str(p, "newsletterId", 36),
        str(p, "subscriber", 254),
        str(p, "url", 2000),
        ctx.correlationId,
        ctx.ip,
        ctx.site.defaultLocale,
      );
    },
  }),
};
