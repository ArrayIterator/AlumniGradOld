/** `campaign.*` and `donation.*`: fundraising campaigns module with donor receipts. */
import { audit } from "../../audit";
import {
  CAMPAIGN_STATUSES,
  createCampaign,
  createDonation,
  getCampaign,
  listCampaigns,
  listDonations,
} from "../../content/campaigns";
import { translateModuleMessage } from "../../content/careers";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { int, oneOf, optStr, paging, str } from "../params";

type P = Record<string, unknown>;

/** Campaigns methods. */
export const campaignMethods: RpcRegistry = {
  "campaign.list": method<P>({
    auth: "users",
    grant: "campaign:read",
    module: "campaigns",
    async handler(p, ctx) {
      const { limit, offset } = paging(p);
      return listCampaigns(ctx.db, {
        status: p.status === undefined ? undefined : oneOf(p, "status", CAMPAIGN_STATUSES),
        limit,
        offset,
      });
    },
  }),

  "campaign.get": method<P>({
    auth: "users",
    grant: "campaign:read",
    module: "campaigns",
    async handler(p, ctx) {
      const campaign = await getCampaign(ctx.db, str(p, "id", 36));
      if (!campaign) {
        throw new RpcError(
          RPC_ERRORS.notFound,
          await translateModuleMessage(ctx.db, "campaigns.campaign.notFound", ctx.site.defaultLocale),
        );
      }
      return campaign;
    },
  }),

  "campaign.create": method<P>({
    auth: "users",
    grant: "campaign:create",
    module: "campaigns",
    async handler(p, ctx) {
      const actor = ctx.session?.ownerId ?? "";
      const endsAt = optStr(p, "endsAt", 40);
      if (endsAt !== null && Number.isNaN(Date.parse(endsAt))) {
        throw new RpcError(
          RPC_ERRORS.invalidParams,
          await translateModuleMessage(ctx.db, "campaigns.campaign.invalidEndsAt", ctx.site.defaultLocale),
          { field: "endsAt" },
        );
      }
      const campaign = await createCampaign(
        ctx.db,
        {
          title: str(p, "title", 255),
          goalAmount: int(p, "goalAmount", 1, Number.MAX_SAFE_INTEGER, 0),
          endsAt,
        },
        ctx.site.defaultLocale,
      );
      await audit(ctx.db, {
        actorUserId: actor,
        action: "campaign.create",
        resourceType: "campaign",
        resourceId: campaign.id,
        after: { title: campaign.title, goalAmount: campaign.goalAmount },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return campaign;
    },
  }),

  "donation.create": method<P>({
    auth: "members",
    module: "campaigns",
    async handler(p, ctx) {
      const memberId = ctx.session?.ownerId ?? "";
      const donation = await createDonation(
        ctx.db,
        {
          campaignId: str(p, "campaignId", 36),
          donorDisplay: str(p, "donorDisplay", 160),
          amount: int(p, "amount", 1, Number.MAX_SAFE_INTEGER, 0),
        },
        { userId: null, memberId },
        ctx.site.defaultLocale,
      );
      await audit(ctx.db, {
        actorUserId: null,
        action: "donation.create",
        resourceType: "donation",
        resourceId: donation.id,
        after: {
          campaignId: donation.campaignId,
          amount: donation.amount,
          receiptNumber: donation.receiptNumber,
        },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return donation;
    },
  }),

  "donation.list": method<P>({
    auth: "users",
    grant: "campaign:read",
    module: "campaigns",
    async handler(p, ctx) {
      const { limit, offset } = paging(p);
      const viewerId = ctx.session?.ownerId ?? "";
      return listDonations(ctx.db, str(p, "campaignId", 36), viewerId, ctx.grants.has("*"), limit, offset);
    },
  }),
};
