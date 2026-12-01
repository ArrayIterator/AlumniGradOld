/**
 * Newsletter system: segmentation, queue dispatch state machine and open/click tracking.
 * This module never sends email itself — actual delivery belongs to the outbound email
 * provider (Worker C's domain). `sendNewsletter` only moves a newsletter through the
 * queue states (`draft`/`scheduled` → `sending` → `sent`) and counts recipients, so the
 * provider worker can pick the `sent` rows up for dispatch.
 *
 * Tracking events have no dedicated table in the baseline migration, so they are recorded
 * in the immutable `audit_logs` trail (`newsletter.open` / `newsletter.click`), which the
 * analytics module can aggregate.
 */
import { audit } from "../audit";
import { type Db, fromDbTime, newId, toDbTime, toNumber } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import { translateModuleMessage } from "./careers";

/** Newsletter segments. `alumni` = verified active alumni users; `members` = active members. */
export const NEWSLETTER_SEGMENTS = ["all", "alumni", "members"] as const;
/** Newsletter segment. */
export type NewsletterSegment = (typeof NEWSLETTER_SEGMENTS)[number];
/** Newsletter states. */
export const NEWSLETTER_STATUSES = ["draft", "scheduled", "sending", "sent"] as const;
/** Newsletter state. */
export type NewsletterStatus = (typeof NEWSLETTER_STATUSES)[number];

/** A newsletter. */
export interface Newsletter {
  id: string;
  subject: string;
  segment: NewsletterSegment;
  body: string;
  status: NewsletterStatus;
  scheduledAt: string | null;
  sentAt: string | null;
  recipientCount: number;
}

/** 1×1 transparent GIF returned by {@link trackOpen} for email tracking pixels. */
export const TRACKING_PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

function toNewsletter(r: Record<string, unknown>): Newsletter {
  const segment = String(r.segment_query) as NewsletterSegment;
  return {
    id: String(r.id),
    subject: String(r.subject),
    segment: NEWSLETTER_SEGMENTS.includes(segment) ? segment : "all",
    body: String(r.body),
    status: r.status as NewsletterStatus,
    scheduledAt: fromDbTime(r.scheduled_at),
    sentAt: fromDbTime(r.sent_at),
    recipientCount: toNumber(r.recipient_count),
  };
}

/** Lists newsletters newest first. */
export async function listNewsletters(db: Db, limit: number, offset: number) {
  const rows = await db.sql`SELECT * FROM newsletters ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM newsletters`;
  return { items: (rows as Record<string, unknown>[]).map(toNewsletter), total: toNumber(count?.n) };
}

/** Loads one newsletter by id, or `null` when it does not exist. */
export async function getNewsletter(db: Db, id: string): Promise<Newsletter | null> {
  const rows = await db.sql`SELECT * FROM newsletters WHERE id = ${id}`;
  return rows[0] ? toNewsletter(rows[0]) : null;
}

/** Fields accepted when creating a newsletter. */
export interface NewsletterInput {
  subject: string;
  segment: NewsletterSegment;
  body: string;
  scheduledAt: string | null;
}

/**
 * Inserts a newsletter in `draft` (or `scheduled` when a future `scheduledAt` is given).
 * @param locale - effective locale for error messages.
 * @returns the stored newsletter.
 * @throws `invalidParams` for an unknown segment or a non-ISO `scheduledAt`.
 */
export async function createNewsletter(db: Db, input: NewsletterInput, locale?: string): Promise<Newsletter> {
  if (!NEWSLETTER_SEGMENTS.includes(input.segment))
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "newsletter.invalidSegment", locale),
      { field: "segment" },
    );
  if (input.scheduledAt !== null && Number.isNaN(Date.parse(input.scheduledAt)))
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "newsletter.invalidScheduledAt", locale),
      { field: "scheduledAt" },
    );
  const id = newId();
  const status: NewsletterStatus = input.scheduledAt === null ? "draft" : "scheduled";
  await db.sql`INSERT INTO newsletters (id, subject, segment_query, body, status, scheduled_at, recipient_count)
    VALUES (${id}, ${input.subject}, ${input.segment}, ${input.body}, ${status},
            ${input.scheduledAt === null ? null : toDbTime(new Date(input.scheduledAt))}, 0)`;
  const saved = await getNewsletter(db, id);
  if (!saved) throw new Error("Newsletter vanished after insert");
  return saved;
}

/**
 * Counts recipients for a segment: verified active alumni users, active members, or both.
 * @param segment - one of {@link NEWSLETTER_SEGMENTS}.
 */
export async function countRecipients(db: Db, segment: NewsletterSegment): Promise<number> {
  const [users] = await db.sql`SELECT COUNT(*) AS n FROM users
    WHERE status = 'active' AND is_verified_alumni = 1`;
  const [members] = await db.sql`SELECT COUNT(*) AS n FROM members WHERE status = 'active'`;
  if (segment === "alumni") return toNumber(users?.n);
  if (segment === "members") return toNumber(members?.n);
  return toNumber(users?.n) + toNumber(members?.n);
}

/**
 * Queues a newsletter for dispatch: `draft`/`scheduled` → `sending` → `sent`.
 * The transition is persisted in two steps so a crash between them leaves the row visibly
 * `sending` instead of silently lost. No email is sent here.
 * @param locale - effective locale for error messages.
 * @returns the newsletter after dispatch, with `recipientCount` and `sentAt` filled.
 * @throws `notFound` for an unknown id, `conflict` when the newsletter was already sent
 * or is already sending.
 */
export async function sendNewsletter(db: Db, id: string, locale?: string): Promise<Newsletter> {
  const before = await getNewsletter(db, id);
  if (!before)
    throw new RpcError(RPC_ERRORS.notFound, await translateModuleMessage(db, "newsletter.notFound", locale));
  if (before.status === "sent" || before.status === "sending")
    throw new RpcError(
      RPC_ERRORS.conflict,
      await translateModuleMessage(db, "newsletter.alreadySent", locale, { status: before.status }),
    );
  const recipients = await countRecipients(db, before.segment);
  const now = toDbTime(new Date());
  await db.sql`UPDATE newsletters SET status = 'sending' WHERE id = ${id}`;
  await db.sql`UPDATE newsletters SET status = 'sent', recipient_count = ${recipients}, sent_at = ${now}
    WHERE id = ${id}`;
  const sent = await getNewsletter(db, id);
  if (!sent) throw new Error("Newsletter vanished after send");
  return sent;
}

/**
 * Records a newsletter open in the audit trail and returns the 1×1 tracking pixel.
 * @param subscriber - opaque subscriber identifier (email or member/user id); never echoed back.
 * @returns the pixel data URI the caller should serve with `image/gif`.
 */
export async function trackOpen(
  db: Db,
  newsletterId: string,
  subscriber: string,
  correlationId: string,
  ip: string | null,
  locale?: string,
): Promise<{ gif: string }> {
  const newsletter = await getNewsletter(db, newsletterId);
  if (!newsletter)
    throw new RpcError(RPC_ERRORS.notFound, await translateModuleMessage(db, "newsletter.notFound", locale));
  await audit(db, {
    actorUserId: null,
    action: "newsletter.open",
    resourceType: "newsletter",
    resourceId: newsletterId,
    after: { subscriberHash: Bun.hash(subscriber).toString(16) },
    correlationId,
    ip,
  });
  return { gif: TRACKING_PIXEL };
}

/**
 * Records a newsletter click in the audit trail.
 * @param url - the link target; only `http(s)` or root-relative URLs are accepted.
 * @returns the URL the caller should redirect to.
 * @throws `invalidParams` for an unsafe redirect target.
 */
export async function trackClick(
  db: Db,
  newsletterId: string,
  subscriber: string,
  url: string,
  correlationId: string,
  ip: string | null,
  locale?: string,
): Promise<{ redirectUrl: string }> {
  const newsletter = await getNewsletter(db, newsletterId);
  if (!newsletter)
    throw new RpcError(RPC_ERRORS.notFound, await translateModuleMessage(db, "newsletter.notFound", locale));
  const safe = /^(https?:)/i.test(url) || (url.startsWith("/") && !url.startsWith("//"));
  if (!safe)
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "newsletter.tracking.invalidUrl", locale),
      { field: "url" },
    );
  await audit(db, {
    actorUserId: null,
    action: "newsletter.click",
    resourceType: "newsletter",
    resourceId: newsletterId,
    after: { subscriberHash: Bun.hash(subscriber).toString(16), url },
    correlationId,
    ip,
  });
  return { redirectUrl: url };
}
