/**
 * Campaigns storage: scholarship & endowment fundraising drives with donor receipts.
 * Amounts are integer minor units (e.g. IDR cents are not used; the smallest currency unit
 * of the campaign currency). Receipt numbers are unique and generated server-side.
 */
import { type Db, fromDbTime, newId, toDbTime, toNumber } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import { translateModuleMessage } from "./careers";

/** Campaign states. */
export const CAMPAIGN_STATUSES = ["draft", "active", "completed", "cancelled"] as const;
/** Campaign state. */
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

/** A fundraising campaign, with its raised total attached. */
export interface Campaign {
  id: string;
  title: string;
  goalAmount: number;
  raisedAmount: number;
  status: CampaignStatus;
  endsAt: string | null;
}

/** A single donation with its receipt. */
export interface Donation {
  id: string;
  campaignId: string;
  userId: string | null;
  memberId: string | null;
  donorDisplay: string;
  amount: number;
  receiptNumber: string;
  donatedAt: string | null;
}

function toCampaign(r: Record<string, unknown>): Campaign {
  return {
    id: String(r.id),
    title: String(r.title),
    goalAmount: toNumber(r.goal_amount),
    raisedAmount: toNumber(r.raised_amount),
    status: r.status as CampaignStatus,
    endsAt: fromDbTime(r.ends_at),
  };
}

function toDonation(r: Record<string, unknown>): Donation {
  return {
    id: String(r.id),
    campaignId: String(r.campaign_id),
    userId: (r.user_id as string | null) ?? null,
    memberId: (r.member_id as string | null) ?? null,
    donorDisplay: String(r.donor_display),
    amount: toNumber(r.amount),
    receiptNumber: String(r.receipt_number),
    donatedAt: fromDbTime(r.donated_at),
  };
}

/** Filters for {@link listCampaigns}. */
export interface CampaignFilter {
  status?: CampaignStatus | undefined;
  limit: number;
  offset: number;
}

/** Lists campaigns newest first, with the raised total summed from donations. */
export async function listCampaigns(db: Db, f: CampaignFilter) {
  const where = f.status ? db.sql`WHERE c.status = ${f.status}` : db.sql`WHERE c.status <> 'cancelled'`;
  const rows = await db.sql`SELECT c.*, COALESCE(SUM(d.amount), 0) AS raised_amount
    FROM campaigns c LEFT JOIN donations d ON d.campaign_id = c.id ${where}
    GROUP BY c.id ORDER BY c.id DESC LIMIT ${f.limit} OFFSET ${f.offset}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM campaigns c ${where}`;
  return { items: (rows as Record<string, unknown>[]).map(toCampaign), total: toNumber(count?.n) };
}

/** Loads one campaign by id with its raised total, or `null` when it does not exist. */
export async function getCampaign(db: Db, id: string): Promise<Campaign | null> {
  const rows = await db.sql`SELECT c.*, COALESCE(SUM(d.amount), 0) AS raised_amount
    FROM campaigns c LEFT JOIN donations d ON d.campaign_id = c.id WHERE c.id = ${id} GROUP BY c.id`;
  return rows[0] ? toCampaign(rows[0]) : null;
}

/** Fields accepted when creating a campaign. */
export interface CampaignInput {
  title: string;
  goalAmount: number;
  endsAt: string | null;
}

/**
 * Inserts a campaign in `draft` status.
 * @param locale - effective locale for error messages.
 * @returns the stored campaign.
 * @throws `invalidParams` when the goal is not a positive integer or `endsAt` is not an ISO date.
 */
export async function createCampaign(db: Db, input: CampaignInput, locale?: string): Promise<Campaign> {
  if (!Number.isInteger(input.goalAmount) || input.goalAmount <= 0) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "campaigns.campaign.invalidGoal", locale),
      { field: "goalAmount" },
    );
  }
  if (input.endsAt !== null && Number.isNaN(Date.parse(input.endsAt))) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "campaigns.campaign.invalidEndsAt", locale),
      { field: "endsAt" },
    );
  }
  const id = newId();
  await db.sql`INSERT INTO campaigns (id, title, goal_amount, status, ends_at)
    VALUES (${id}, ${input.title}, ${input.goalAmount}, 'draft',
            ${input.endsAt === null ? null : toDbTime(new Date(input.endsAt))})`;
  const saved = await getCampaign(db, id);
  if (!saved) {
    throw new Error("Campaign vanished after insert");
  }
  return saved;
}

/** Generates a receipt number of the form `RCPT-20261201-<8 hex>`. */
export function generateReceiptNumber(now: Date = new Date()): string {
  const date = now.toISOString().slice(0, 10).replaceAll("-", "");
  const suffix = Bun.randomUUIDv7().replaceAll("-", "").slice(0, 8).toUpperCase();
  return `RCPT-${date}-${suffix}`;
}

/** Fields accepted when recording a donation. */
export interface DonationInput {
  campaignId: string;
  donorDisplay: string;
  amount: number;
}

/**
 * Records a donation against an active campaign and issues a unique receipt.
 * @param donor - exactly one of `userId` / `memberId` identifies the donor; the other is `null`.
 * @param locale - effective locale for error messages.
 * @returns the stored donation.
 * @throws `invalidParams` for a non-positive amount, `notFound` for an unknown campaign,
 * `conflict` when the campaign is not active.
 * @security The donor id is taken from the authenticated session, never from client input,
 * so a caller cannot attribute a donation to someone else.
 */
export async function createDonation(
  db: Db,
  input: DonationInput,
  donor: { userId: string | null; memberId: string | null },
  locale?: string,
): Promise<Donation> {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "campaigns.donation.invalidAmount", locale),
      { field: "amount" },
    );
  }
  const campaign = await getCampaign(db, input.campaignId);
  if (!campaign) {
    throw new RpcError(
      RPC_ERRORS.notFound,
      await translateModuleMessage(db, "campaigns.campaign.notFound", locale),
    );
  }
  if (campaign.status !== "active") {
    throw new RpcError(
      RPC_ERRORS.conflict,
      await translateModuleMessage(db, "campaigns.campaign.notActive", locale),
    );
  }
  const id = newId();
  const now = toDbTime(new Date());
  // Receipt numbers are unique; retry once on the (astronomically unlikely) collision.
  let receipt = generateReceiptNumber();
  try {
    await db.sql`INSERT INTO donations (id, campaign_id, user_id, member_id, donor_display, amount,
      receipt_number, donated_at) VALUES (${id}, ${input.campaignId}, ${donor.userId}, ${donor.memberId},
      ${input.donorDisplay}, ${input.amount}, ${receipt}, ${now})`;
  } catch {
    receipt = generateReceiptNumber();
    await db.sql`INSERT INTO donations (id, campaign_id, user_id, member_id, donor_display, amount,
      receipt_number, donated_at) VALUES (${id}, ${input.campaignId}, ${donor.userId}, ${donor.memberId},
      ${input.donorDisplay}, ${input.amount}, ${receipt}, ${now})`;
  }
  const rows = await db.sql`SELECT * FROM donations WHERE id = ${id}`;
  if (!rows[0]) {
    throw new Error("Donation vanished after insert");
  }
  return toDonation(rows[0]);
}

/**
 * Lists donations for a campaign, newest first. Donor isolation: a non-superadmin caller
 * sees only donations they made (`user_id = viewerId`); the wildcard holder sees all.
 */
export async function listDonations(
  db: Db,
  campaignId: string,
  viewerId: string,
  seeAll: boolean,
  limit: number,
  offset: number,
) {
  const where = seeAll
    ? db.sql`WHERE campaign_id = ${campaignId}`
    : db.sql`WHERE campaign_id = ${campaignId} AND user_id = ${viewerId}`;
  const rows = await db.sql`SELECT * FROM donations ${where}
    ORDER BY donated_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM donations ${where}`;
  return { items: (rows as Record<string, unknown>[]).map(toDonation), total: toNumber(count?.n) };
}
