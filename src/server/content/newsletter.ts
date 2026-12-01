/**
 * Newsletter system: segmentation, queue dispatch state machine and open/click tracking.
 * `sendNewsletter` actually delivers: it resolves the segment's recipient emails
 * and sends the newsletter through the active outbound email provider
 * (`../providers/email`), one message per recipient. Delivery is counted
 * (`deliveredCount` / `failedCount`); a total delivery failure leaves the row in
 * its previous state so the send can be retried, and a partial failure still
 * marks the newsletter `sent` with the counts in the audit trail. `dryRun`
 * resolves recipients without sending or changing state.
 *
 * Tracking events have no dedicated table in the baseline migration, so they are recorded
 * in the immutable `audit_logs` trail (`newsletter.open` / `newsletter.click`), which the
 * analytics module can aggregate.
 */
import { audit } from "../audit";
import { type Db, fromDbTime, newId, toDbTime, toNumber } from "../db";
import { type OutboundEmail, sendEmail } from "../providers/email";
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
  if (!NEWSLETTER_SEGMENTS.includes(input.segment)) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "newsletter.invalidSegment", locale),
      { field: "segment" },
    );
  }
  if (input.scheduledAt !== null && Number.isNaN(Date.parse(input.scheduledAt))) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "newsletter.invalidScheduledAt", locale),
      { field: "scheduledAt" },
    );
  }
  const id = newId();
  const status: NewsletterStatus = input.scheduledAt === null ? "draft" : "scheduled";
  await db.sql`INSERT INTO newsletters (id, subject, segment_query, body, status, scheduled_at, recipient_count)
    VALUES (${id}, ${input.subject}, ${input.segment}, ${input.body}, ${status},
            ${input.scheduledAt === null ? null : toDbTime(new Date(input.scheduledAt))}, 0)`;
  const saved = await getNewsletter(db, id);
  if (!saved) {
    throw new Error("Newsletter vanished after insert");
  }
  return saved;
}

/**
 * Counts recipients for a segment: verified active alumni users, active members, or both.
 * @param segment - one of {@link NEWSLETTER_SEGMENTS}.
 */
export async function countRecipients(db: Db, segment: NewsletterSegment): Promise<number> {
  return (await listRecipientEmails(db, segment)).length;
}

/**
 * Resolves the recipient email addresses for a segment, deduplicated case-insensitively
 * (one person can hold both a `users` and a `members` account with the same address).
 * @param segment - one of {@link NEWSLETTER_SEGMENTS}.
 * @returns deduplicated lowercase email addresses.
 */
export async function listRecipientEmails(db: Db, segment: NewsletterSegment): Promise<string[]> {
  const emails: string[] = [];
  if (segment === "alumni" || segment === "all") {
    const rows = await db.sql`SELECT email FROM users WHERE status = 'active' AND is_verified_alumni = 1`;
    for (const r of rows as Record<string, unknown>[]) {
      emails.push(String(r.email).toLowerCase());
    }
  }
  if (segment === "members" || segment === "all") {
    const rows = await db.sql`SELECT email FROM members WHERE status = 'active'`;
    for (const r of rows as Record<string, unknown>[]) {
      emails.push(String(r.email).toLowerCase());
    }
  }
  return [...new Set(emails)];
}

/** A newsletter plus its delivery outcome. */
export interface NewsletterDelivery extends Newsletter {
  /** Recipients the provider accepted. */
  deliveredCount: number;
  /** Recipients whose send failed (provider error). */
  failedCount: number;
}

/** Sends one email; defaults to the active provider via {@link sendEmail}. */
export type NewsletterDeliver = (db: Db, appSecret: string, email: OutboundEmail) => Promise<string>;

/** Options for {@link sendNewsletter}. */
export interface SendNewsletterOptions {
  /** Application secret for decrypting the active email provider's config. */
  appSecret: string;
  /**
   * When `true`, resolve recipients and report the count without sending anything
   * or changing the newsletter's state.
   */
  dryRun?: boolean;
  /** Delivery function override (tests inject a stub; production uses `sendEmail`). */
  deliver?: NewsletterDeliver;
}

/**
 * Sends a newsletter to its segment: `draft`/`scheduled` → `sending` → `sent`.
 * Every recipient gets one message through the active email provider.
 * The transition is persisted in two steps so a crash between them leaves the row visibly
 * `sending` instead of silently lost.
 *
 * Failure semantics: with recipients but zero deliveries the row is reverted to its
 * previous state and an `internal` error is thrown, so the operator can fix the
 * provider and retry; a partial failure still marks the newsletter `sent` with
 * `deliveredCount`/`failedCount` recorded. With zero recipients the newsletter is
 * marked `sent` with no delivery attempted.
 * @param locale - effective locale for error messages.
 * @returns the newsletter after dispatch, with `recipientCount`, `deliveredCount`,
 * `failedCount` and `sentAt` filled (except for a dry run, which changes nothing).
 * @throws `notFound` for an unknown id, `conflict` when the newsletter was already sent
 * or is already sending, `internal` when no recipient could be reached.
 */
export async function sendNewsletter(
  db: Db,
  id: string,
  locale: string | undefined,
  options: SendNewsletterOptions,
): Promise<NewsletterDelivery> {
  const before = await getNewsletter(db, id);
  if (!before) {
    throw new RpcError(RPC_ERRORS.notFound, await translateModuleMessage(db, "newsletter.notFound", locale));
  }
  if (before.status === "sent" || before.status === "sending") {
    throw new RpcError(
      RPC_ERRORS.conflict,
      await translateModuleMessage(db, "newsletter.alreadySent", locale, { status: before.status }),
    );
  }
  const recipients = await listRecipientEmails(db, before.segment);
  if (options.dryRun) {
    return { ...before, recipientCount: recipients.length, deliveredCount: 0, failedCount: 0 };
  }
  const deliver: NewsletterDeliver = options.deliver ?? sendEmail;
  const now = toDbTime(new Date());
  await db.sql`UPDATE newsletters SET status = 'sending' WHERE id = ${id}`;
  let delivered = 0;
  let failed = 0;
  for (const to of recipients) {
    try {
      await deliver(db, options.appSecret, {
        to,
        subject: before.subject,
        text: before.body,
        html: before.body,
      });
      delivered += 1;
    } catch {
      failed += 1;
    }
  }
  if (recipients.length > 0 && delivered === 0) {
    await db.sql`UPDATE newsletters SET status = ${before.status} WHERE id = ${id}`;
    throw new RpcError(
      RPC_ERRORS.internal,
      await translateModuleMessage(db, "newsletter.deliveryFailed", locale, {
        delivered: 0,
        recipients: recipients.length,
      }),
    );
  }
  await db.sql`UPDATE newsletters SET status = 'sent', recipient_count = ${recipients.length}, sent_at = ${now}
    WHERE id = ${id}`;
  const sent = await getNewsletter(db, id);
  if (!sent) {
    throw new Error("Newsletter vanished after send");
  }
  return { ...sent, deliveredCount: delivered, failedCount: failed };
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
  if (!newsletter) {
    throw new RpcError(RPC_ERRORS.notFound, await translateModuleMessage(db, "newsletter.notFound", locale));
  }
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
  if (!newsletter) {
    throw new RpcError(RPC_ERRORS.notFound, await translateModuleMessage(db, "newsletter.notFound", locale));
  }
  const safe = /^(https?:)/i.test(url) || (url.startsWith("/") && !url.startsWith("//"));
  if (!safe) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "newsletter.tracking.invalidUrl", locale),
      { field: "url" },
    );
  }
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
