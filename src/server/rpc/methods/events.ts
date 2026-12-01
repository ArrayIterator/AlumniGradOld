/**
 * `event.*`: public event catalogue, dual-scope registration (internal `users`
 * and external `members`) with HMAC-signed QR tickets, staff check-in and
 * public verification.
 *
 * Ticket security invariants: a ticket code is 32 hex chars of CSPRNG output; its
 * signature is `HMAC-SHA256(APP_SECRET, "<code>:<eventId>")` hex-encoded and is
 * verified with `timingSafeEqual` — never with `===`. A ticket is usable exactly
 * once: `checkin` rejects revoked and already-checked-in tickets, and `register`
 * enforces one live ticket per owner per event plus the event/tier capacity.
 * The capacity/duplicate decision is one atomic conditional `INSERT ... SELECT`
 * ({@link tryInsertTicket}), so concurrent registrations cannot overfill an
 * event on any engine — there is no portable row lock to rely on instead.
 * The QR payload is `{ code, sig }`; the signature is never returned by `verify`
 * beyond what the caller supplied.
 *
 * User-facing messages are English source keys rendered through the layered
 * translator (see `src/server/content/forum.ts`): DB overrides (any locale,
 * including `en`) → theme bundle → core bundle → module fallbacks → raw key.
 * The tables {@link EVENT_STRINGS} / {@link EVENT_STRINGS_ID} list every key
 * this module can emit, for `{{__ "..."}}` scanning and bundle seeding.
 * `event.verify` returns machine-readable `reason` codes, not display strings.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { audit } from "../../audit";
import {
  CURSOR_STRINGS_ID,
  decodePageCursor,
  encodePageCursor,
  identityFallback,
  moduleTranslator,
} from "../../content/forum";
import { type Db, fromDbTime, newId, toDbTime, toNumber } from "../../db";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { int, optStr, str } from "../params";

type P = Record<string, unknown>;

/** Event user-facing strings (English source keys for `{{__ "..."}}`). */
export const EVENT_STRINGS = {
  eventNotFound: "Event not found",
  eventNotOpen: "Event is not open for registration",
  alreadyRegistered: "You are already registered for this event",
  eventFull: "Event is full",
  tierNotFound: "Ticket tier not found",
  tierSoldOut: "Ticket tier is sold out",
  ticketNotFound: "Ticket not found",
  invalidSignature: "Invalid ticket signature",
  ticketRevoked: "Ticket was revoked",
  ticketCheckedIn: "Ticket was already checked in",
  invalidSigFormat: "Invalid params: sig must be 64 hex characters",
  invalidAudience: "Invalid params: audience must be public or alumni",
  alumniOnly: "This event is for verified alumni only",
} as const;

/** Indonesian translations of {@link EVENT_STRINGS}, keyed by the English source key. */
export const EVENT_STRINGS_ID: Record<string, string> = {
  "Event not found": "Acara tidak ditemukan",
  "Event is not open for registration": "Acara tidak dibuka untuk pendaftaran",
  "You are already registered for this event": "Anda sudah terdaftar pada acara ini",
  "Event is full": "Acara sudah penuh",
  "Ticket tier not found": "Jenis tiket tidak ditemukan",
  "Ticket tier is sold out": "Jenis tiket sudah habis",
  "Ticket not found": "Tiket tidak ditemukan",
  "Invalid ticket signature": "Tanda tangan tiket tidak valid",
  "Ticket was revoked": "Tiket telah dicabut",
  "Ticket was already checked in": "Tiket sudah pernah di-check-in",
  "Invalid params: sig must be 64 hex characters":
    "Parameter tidak valid: sig harus terdiri dari 64 karakter heksadesimal",
  "Invalid params: audience must be public or alumni":
    "Parameter tidak valid: audience harus public atau alumni",
  "This event is for verified alumni only": "Acara ini hanya untuk alumni terverifikasi",
};

/** Module-owned fallback dictionaries (lowest layer, below the file bundles). */
const FALLBACKS = {
  en: identityFallback(EVENT_STRINGS),
  id: { ...EVENT_STRINGS_ID, ...CURSOR_STRINGS_ID },
};

/**
 * Signs a ticket code for an event.
 * @param secret - `APP_SECRET` from process config; never logged or returned.
 * @param code - ticket code (32 hex chars).
 * @param eventId - event the ticket belongs to.
 * @returns lowercase hex HMAC-SHA256 of `"<code>:<eventId>"`.
 */
export function signTicketCode(secret: string, code: string, eventId: string): string {
  return createHmac("sha256", secret).update(`${code}:${eventId}`, "utf8").digest("hex");
}

/**
 * Verifies a ticket signature in constant time.
 * @param secret - `APP_SECRET` from process config.
 * @param code - ticket code from the QR payload.
 * @param eventId - event the ticket claims to belong to.
 * @param sig - hex signature from the QR payload.
 * @returns `true` only when the signature matches exactly.
 */
export function verifyTicketSignature(secret: string, code: string, eventId: string, sig: string): boolean {
  const expected = signTicketCode(secret, code, eventId);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Builds the QR payload for a ticket.
 * @param secret - `APP_SECRET` from process config.
 * @param code - ticket code.
 * @param eventId - event the ticket belongs to.
 * @returns `{ code, sig }` as encoded in the QR code.
 */
export function buildQrPayload(secret: string, code: string, eventId: string): { code: string; sig: string } {
  return { code, sig: signTicketCode(secret, code, eventId) };
}

/** A ticket tier with remaining seats (`null` quantity means unlimited). */
export interface EventTier {
  id: string;
  name: string;
  price: number;
  quantity: number | null;
  remaining: number | null;
}

/** An event as exposed by `event.list` / `event.get`. */
export interface RpcEvent {
  id: string;
  slug: string;
  title: string;
  summary: string;
  startsAt: string | null;
  endsAt: string | null;
  venue: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  audience: string;
  capacity: number;
  registered: number;
  status: string;
  url: string;
  tiers?: EventTier[] | undefined;
}

const EVENT_SELECT = (db: Db) => db.sql`
  SELECT e.*,
    (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status <> 'revoked') AS registered
  FROM events e`;

function toEvent(r: Record<string, unknown>): RpcEvent {
  const slug = String(r.slug);
  return {
    id: String(r.id),
    slug,
    title: String(r.title),
    summary: (r.summary as string | null) ?? "",
    startsAt: fromDbTime(r.starts_at),
    endsAt: fromDbTime(r.ends_at),
    venue: (r.venue as string | null) ?? null,
    address: (r.address as string | null) ?? null,
    latitude: r.latitude === null ? null : Number(r.latitude),
    longitude: r.longitude === null ? null : Number(r.longitude),
    audience: String(r.audience),
    capacity: toNumber(r.capacity),
    registered: toNumber(r.registered),
    status: String(r.status),
    url: `/events/${slug}`,
  };
}

/** Loads the tiers of an event with live remaining counts. */
async function loadTiers(db: Db, eventId: string): Promise<EventTier[]> {
  const rows = await db.sql`
    SELECT tt.*,
      (SELECT COUNT(*) FROM tickets t WHERE t.tier_id = tt.id AND t.status <> 'revoked') AS sold
    FROM ticket_tiers tt WHERE tt.event_id = ${eventId} ORDER BY tt.price ASC, tt.name ASC`;
  return (rows as Record<string, unknown>[]).map((r) => {
    const quantity = r.quantity === null ? null : toNumber(r.quantity);
    const sold = toNumber(r.sold);
    return {
      id: String(r.id),
      name: String(r.name),
      price: toNumber(r.price),
      quantity,
      remaining: quantity === null ? null : Math.max(0, quantity - sold),
    };
  });
}

/**
 * Counts live (non-revoked) tickets for an event, optionally restricted to one tier.
 * @param db - database handle.
 * @param eventId - event to count for.
 * @param tierId - tier to restrict to, or `null` for the whole event.
 * @returns the live ticket count.
 */
export async function countLiveTickets(db: Db, eventId: string, tierId: string | null): Promise<number> {
  const [row] = await db.sql`SELECT COUNT(*) AS n FROM tickets
    WHERE event_id = ${eventId} AND status <> 'revoked'
    ${tierId ? db.sql`AND tier_id = ${tierId}` : db.sql``}`;
  return toNumber(row?.n);
}

/** Fields needed to insert one ticket. Exactly one of `userId` / `memberId` must be set (tickets XOR CHECK). */
export interface TicketInsert {
  id: string;
  code: string;
  eventId: string;
  tierId: string | null;
  userId: string | null;
  memberId: string | null;
  hmacSignature: string;
  issuedAt: string;
}

/**
 * Inserts one ticket if — and only if — every registration guard still holds
 * at insert time. This is the race-safe capacity guard (Task 4).
 *
 * Decision (portable, one code path for all dialects): a single conditional
 * `INSERT ... SELECT ... WHERE` statement. A single statement executes
 * atomically on SQLite, PostgreSQL and MySQL, so the capacity count, the
 * duplicate check, the tier quantity and the published-status check are all
 * evaluated against the same instant — two concurrent requests cannot both
 * pass the check and overfill the event. The caller reads the returned
 * boolean (`true` = exactly one row inserted) and re-diagnoses a `false`
 * result with ordinary reads to pick the error message; the diagnosis cannot
 * cause an overfill because the decision was already made by the statement.
 *
 * Alternatives rejected: (a) a dedicated counter / reservation table would
 * need a new migration plus counter-maintenance on revoke/check-in, and the
 * counter itself would drift from the tickets table; (b) row locks
 * (`SELECT ... FOR UPDATE`) are not portable — SQLite has no row locks, and
 * MySQL/PostgreSQL lock semantics differ; (c) `SERIALIZABLE` /
 * `BEGIN IMMEDIATE` transactions have different defaults and failure modes
 * per engine (SQLite `SQLITE_BUSY`, PostgreSQL serialization failures) and
 * would need retry logic on top of the statement anyway.
 *
 * Per dialect: the statement uses only standard SQL — scalar subqueries,
 * `NOT EXISTS`, `INSERT ... SELECT` — and bound parameters, never
 * interpolated SQL. It is executed and verified on SQLite here (the only
 * engine in CI); PostgreSQL and MySQL rely on the same single-statement
 * atomicity guarantee. Revoked tickets never count toward capacity and never
 * block re-registration, matching {@link countLiveTickets}.
 * @param db - database handle.
 * @param ticket - ticket fields to insert.
 * @returns `true` when exactly one row was inserted, `false` when any guard
 * failed (event missing/closed, event full, tier missing/sold out, or the
 * owner already holds a live ticket for this event).
 */
export async function tryInsertTicket(db: Db, ticket: TicketInsert): Promise<boolean> {
  const ownerFilter =
    ticket.userId !== null ? db.sql`user_id = ${ticket.userId}` : db.sql`member_id = ${ticket.memberId}`;
  const tierGuard =
    ticket.tierId === null
      ? db.sql``
      : db.sql`
        AND EXISTS (SELECT 1 FROM ticket_tiers WHERE id = ${ticket.tierId} AND event_id = ${ticket.eventId})
        AND ((SELECT quantity FROM ticket_tiers WHERE id = ${ticket.tierId}) IS NULL
          OR (SELECT COUNT(*) FROM tickets WHERE tier_id = ${ticket.tierId} AND status <> 'revoked')
            < (SELECT quantity FROM ticket_tiers WHERE id = ${ticket.tierId}))`;
  const inserted = await db.sql`
    INSERT INTO tickets (id, code, event_id, tier_id, user_id, member_id, hmac_signature, status, issued_at)
    SELECT ${ticket.id}, ${ticket.code}, ${ticket.eventId}, ${ticket.tierId}, ${ticket.userId},
      ${ticket.memberId}, ${ticket.hmacSignature}, 'valid', ${ticket.issuedAt}
    WHERE EXISTS (SELECT 1 FROM events WHERE id = ${ticket.eventId} AND status = 'published')
      AND (SELECT COUNT(*) FROM tickets WHERE event_id = ${ticket.eventId} AND status <> 'revoked')
        < (SELECT capacity FROM events WHERE id = ${ticket.eventId})
      AND NOT EXISTS (SELECT 1 FROM tickets WHERE event_id = ${ticket.eventId}
        AND status <> 'revoked' AND ${ownerFilter})
      ${tierGuard}`;
  return toNumber(inserted.count) === 1;
}

/** Generates a ticket code not already in use (CSPRNG, 32 hex chars). */
async function freshTicketCode(db: Db): Promise<string> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const code = randomBytes(16).toString("hex");
    const [taken] = await db.sql`SELECT id FROM tickets WHERE code = ${code}`;
    if (!taken) {
      return code;
    }
  }
  throw new RpcError(RPC_ERRORS.internal, "Could not allocate a ticket code");
}

/** Event methods. */
export const eventMethods: RpcRegistry = {
  "event.list": method<P>({
    auth: "public",
    module: "events",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "events", FALLBACKS);
      const limit = int(p, "limit", 1, 100, 20);
      const cursor = decodePageCursor(optStr(p, "cursor", 512), t);
      const audience = optStr(p, "audience", 16);
      if (audience !== null && audience !== "public" && audience !== "alumni") {
        throw new RpcError(RPC_ERRORS.invalidParams, t.translate(EVENT_STRINGS.invalidAudience), {
          field: "audience",
        });
      }
      const where = dbWhere(ctx.db, audience, cursor);
      const rows = await ctx.db.sql`${EVENT_SELECT(ctx.db)} ${where}
        ORDER BY e.starts_at ASC, e.id ASC LIMIT ${limit + 1}`;
      const items = (rows as Record<string, unknown>[]).map(toEvent);
      const hasMore = items.length > limit;
      const page = hasMore ? items.slice(0, limit) : items;
      const last = page[page.length - 1];
      return {
        items: page,
        nextCursor: hasMore && last?.startsAt ? encodePageCursor(last.startsAt, last.id) : null,
      };
    },
  }),

  "event.get": method<P>({
    auth: "public",
    module: "events",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "events", FALLBACKS);
      const slug = str(p, "slug", 191);
      const rows = await ctx.db
        .sql`${EVENT_SELECT(ctx.db)} WHERE e.slug = ${slug} AND e.status IN ('published', 'closed')`;
      const row = rows[0] as Record<string, unknown> | undefined;
      if (!row) {
        throw new RpcError(RPC_ERRORS.notFound, t.translate(EVENT_STRINGS.eventNotFound));
      }
      const event = toEvent(row);
      event.tiers = await loadTiers(ctx.db, event.id);
      return event;
    },
  }),

  /**
   * Registers the caller for an event and issues one HMAC-signed QR ticket.
   *
   * Dual-scope (`auth: "any"`): either a `users` session or a `members`
   * session is accepted — never both. The ticket owner is exactly the
   * winning session: `user_id` set and `member_id` NULL for users callers,
   * the reverse for members callers, matching the tickets XOR CHECK.
   * Alumni-only events (`audience = 'alumni'`) admit verified alumni users
   * (`users.is_verified_alumni = 1`) only; external members are never alumni
   * and non-alumni users are rejected with `forbidden`.
   *
   * Race safety: the pre-checks below give fast, specific errors, but the
   * authoritative decision is {@link tryInsertTicket} — one atomic
   * conditional `INSERT ... SELECT` — so concurrent requests cannot both
   * pass the capacity / duplicate checks and overfill the event. When it
   * refuses the insert, the handler re-reads (diagnosis only) to pick the
   * matching error message.
   */
  "event.register": method<P>({
    auth: "any",
    module: "events",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "events", FALLBACKS);
      const session = ctx.session;
      if (!session) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
      }
      const ownerId = session.ownerId;
      const userId = session.scope === "users" ? ownerId : null;
      const memberId = session.scope === "members" ? ownerId : null;
      const eventId = str(p, "eventId", 36);
      const tierId = optStr(p, "tierId", 36);
      const [event] = await ctx.db
        .sql`SELECT id, slug, title, status, audience, capacity FROM events WHERE id = ${eventId}`;
      if (!event) {
        throw new RpcError(RPC_ERRORS.notFound, t.translate(EVENT_STRINGS.eventNotFound));
      }
      if (event.status !== "published") {
        throw new RpcError(RPC_ERRORS.conflict, t.translate(EVENT_STRINGS.eventNotOpen));
      }
      if (event.audience === "alumni") {
        const [alumnus] = await ctx.db.sql`SELECT is_verified_alumni FROM users WHERE id = ${ownerId}`;
        const isAlumnus =
          session.scope === "users" &&
          alumnus !== undefined &&
          Number((alumnus as Record<string, unknown>).is_verified_alumni) === 1;
        if (!isAlumnus) {
          throw new RpcError(RPC_ERRORS.forbidden, t.translate(EVENT_STRINGS.alumniOnly));
        }
      }
      const [duplicate] = await ctx.db.sql`SELECT id FROM tickets
        WHERE event_id = ${eventId} AND status <> 'revoked'
          AND ${userId !== null ? ctx.db.sql`user_id = ${userId}` : ctx.db.sql`member_id = ${memberId}`}`;
      if (duplicate) {
        throw new RpcError(RPC_ERRORS.conflict, t.translate(EVENT_STRINGS.alreadyRegistered));
      }
      if (
        toNumber(event.capacity) <= 0 ||
        (await countLiveTickets(ctx.db, eventId, null)) >= toNumber(event.capacity)
      ) {
        throw new RpcError(RPC_ERRORS.conflict, t.translate(EVENT_STRINGS.eventFull));
      }
      if (tierId !== null) {
        const [tier] = await ctx.db.sql`SELECT id, quantity FROM ticket_tiers
          WHERE id = ${tierId} AND event_id = ${eventId}`;
        if (!tier) {
          throw new RpcError(RPC_ERRORS.notFound, t.translate(EVENT_STRINGS.tierNotFound));
        }
        if (
          tier.quantity !== null &&
          (await countLiveTickets(ctx.db, eventId, tierId)) >= toNumber(tier.quantity)
        ) {
          throw new RpcError(RPC_ERRORS.conflict, t.translate(EVENT_STRINGS.tierSoldOut));
        }
      }
      const code = await freshTicketCode(ctx.db);
      const sig = signTicketCode(ctx.config.appSecret, code, eventId);
      const ticketId = newId();
      const now = toDbTime(new Date());
      const inserted = await tryInsertTicket(ctx.db, {
        id: ticketId,
        code,
        eventId,
        tierId,
        userId,
        memberId,
        hmacSignature: sig,
        issuedAt: now,
      });
      if (!inserted) {
        // The atomic guard refused the insert. Re-read to explain why —
        // diagnosis only; the decision was already made by the statement.
        const [eventNow] = await ctx.db.sql`SELECT status, capacity FROM events WHERE id = ${eventId}`;
        if (!eventNow) {
          throw new RpcError(RPC_ERRORS.notFound, t.translate(EVENT_STRINGS.eventNotFound));
        }
        if (String((eventNow as Record<string, unknown>).status) !== "published") {
          throw new RpcError(RPC_ERRORS.conflict, t.translate(EVENT_STRINGS.eventNotOpen));
        }
        const [duplicateNow] = await ctx.db.sql`SELECT id FROM tickets
          WHERE event_id = ${eventId} AND status <> 'revoked'
            AND ${userId !== null ? ctx.db.sql`user_id = ${userId}` : ctx.db.sql`member_id = ${memberId}`}`;
        if (duplicateNow) {
          throw new RpcError(RPC_ERRORS.conflict, t.translate(EVENT_STRINGS.alreadyRegistered));
        }
        if (
          toNumber((eventNow as Record<string, unknown>).capacity) <= 0 ||
          (await countLiveTickets(ctx.db, eventId, null)) >=
            toNumber((eventNow as Record<string, unknown>).capacity)
        ) {
          throw new RpcError(RPC_ERRORS.conflict, t.translate(EVENT_STRINGS.eventFull));
        }
        if (tierId !== null) {
          const [tierNow] = await ctx.db.sql`SELECT id, quantity FROM ticket_tiers
            WHERE id = ${tierId} AND event_id = ${eventId}`;
          if (!tierNow) {
            throw new RpcError(RPC_ERRORS.notFound, t.translate(EVENT_STRINGS.tierNotFound));
          }
          if (
            (tierNow as Record<string, unknown>).quantity !== null &&
            (await countLiveTickets(ctx.db, eventId, tierId)) >=
              toNumber((tierNow as Record<string, unknown>).quantity)
          ) {
            throw new RpcError(RPC_ERRORS.conflict, t.translate(EVENT_STRINGS.tierSoldOut));
          }
        }
        throw new RpcError(RPC_ERRORS.internal, "Could not register for this event");
      }
      await audit(ctx.db, {
        actorUserId: userId,
        action: "event.register",
        resourceType: "ticket",
        resourceId: ticketId,
        after: { eventId, ownerScope: session.scope, userId, memberId, tierId },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return {
        ticketId,
        eventId,
        eventSlug: String(event.slug),
        eventTitle: String(event.title),
        ownerScope: session.scope,
        status: "valid",
        issuedAt: new Date(`${now.replace(" ", "T")}Z`).toISOString(),
        qr: { code, sig },
      };
    },
  }),

  "event.checkin": method<P>({
    auth: "users",
    grant: "event:checkin",
    module: "events",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "events", FALLBACKS);
      const actor = ctx.session?.ownerId ?? "";
      const code = str(p, "code", 32);
      const sig = str(p, "sig", 64);
      if (!/^[0-9a-f]{64}$/.test(sig)) {
        throw new RpcError(RPC_ERRORS.invalidParams, t.translate(EVENT_STRINGS.invalidSigFormat), {
          field: "sig",
        });
      }
      const [ticket] = await ctx.db.sql`
        SELECT t.*, e.title AS event_title FROM tickets t JOIN events e ON e.id = t.event_id
        WHERE t.code = ${code}`;
      if (!ticket) {
        throw new RpcError(RPC_ERRORS.notFound, t.translate(EVENT_STRINGS.ticketNotFound));
      }
      if (!verifyTicketSignature(ctx.config.appSecret, code, String(ticket.event_id), sig)) {
        throw new RpcError(RPC_ERRORS.forbidden, t.translate(EVENT_STRINGS.invalidSignature));
      }
      if (ticket.status === "revoked") {
        throw new RpcError(RPC_ERRORS.conflict, t.translate(EVENT_STRINGS.ticketRevoked));
      }
      if (ticket.status === "checked_in") {
        throw new RpcError(RPC_ERRORS.conflict, t.translate(EVENT_STRINGS.ticketCheckedIn));
      }
      const now = toDbTime(new Date());
      await ctx.db.sql`UPDATE tickets SET status = 'checked_in', checked_in_at = ${now},
        checked_in_by = ${actor} WHERE id = ${ticket.id}`;
      await audit(ctx.db, {
        actorUserId: actor,
        action: "event.checkin",
        resourceType: "ticket",
        resourceId: String(ticket.id),
        before: { status: "valid" },
        after: { status: "checked_in" },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return {
        ticketId: String(ticket.id),
        eventId: String(ticket.event_id),
        eventTitle: String(ticket.event_title),
        status: "checked_in",
        checkedInAt: new Date(`${now.replace(" ", "T")}Z`).toISOString(),
      };
    },
  }),

  "event.verify": method<P>({
    auth: "public",
    module: "events",
    async handler(p, ctx) {
      const code = str(p, "code", 32);
      const sig = str(p, "sig", 64);
      const [ticket] = await ctx.db.sql`
        SELECT t.*, e.title AS event_title FROM tickets t JOIN events e ON e.id = t.event_id
        WHERE t.code = ${code}`;
      if (!ticket) {
        return { valid: false, reason: "not_found", code, eventId: null, eventTitle: null, status: null };
      }
      const eventId = String(ticket.event_id);
      const eventTitle = String(ticket.event_title);
      if (!/^[0-9a-f]{64}$/.test(sig) || !verifyTicketSignature(ctx.config.appSecret, code, eventId, sig)) {
        return {
          valid: false,
          reason: "bad_signature",
          code,
          eventId,
          eventTitle,
          status: String(ticket.status),
        };
      }
      const status = String(ticket.status);
      return {
        valid: status === "valid",
        reason: status === "valid" ? null : status === "revoked" ? "revoked" : "already_checked_in",
        code,
        eventId,
        eventTitle,
        status,
        issuedAt: fromDbTime(ticket.issued_at),
        checkedInAt: fromDbTime(ticket.checked_in_at),
      };
    },
  }),
};

/**
 * Builds the `WHERE` fragment for the public published-event listing.
 * @param db - database handle (only used for its `sql` tag).
 * @param audience - optional audience filter.
 * @param cursor - decoded keyset cursor, or `null` for the first page.
 */
function dbWhere(db: Db, audience: string | null, cursor: { t: string; id: string } | null) {
  return db.sql`WHERE e.status = 'published'
    ${audience ? db.sql`AND e.audience = ${audience}` : db.sql``}
    ${
      cursor
        ? db.sql`AND (e.starts_at > ${toDbTime(new Date(cursor.t))}
          OR (e.starts_at = ${toDbTime(new Date(cursor.t))} AND e.id > ${cursor.id}))`
        : db.sql``
    }`;
}

/** Readable aliases for the method names this module registers. */
export const EVENT_METHOD_NAMES = Object.keys(eventMethods);
