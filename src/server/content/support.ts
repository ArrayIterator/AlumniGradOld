/**
 * Helpdesk ticketing for `members` and `users`: categories with SLA hours,
 * priority, agent assignment, internal notes and optional links to an event,
 * product or invoice.
 *
 * Security invariants: a member can only ever see tickets they requested and
 * can never see (or send) internal messages; a staff caller needs the matching
 * `support:*` grant for queue access, replies and assignment; every optional
 * `event_id` / `product_id` / `invoice_id` link is validated to exist before
 * the ticket is stored, so tickets can never point at phantom records.
 */
import type { Translator } from "../../shared/theme";
import { type Db, fromDbTime, newId, toDbTime, toNumber } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import { type CursorPage, decodeCursor, nextCursorFor } from "./certificates";
import { msg } from "./i18n";

/** Support ticket priorities. */
export const SUPPORT_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
/** Support ticket priority. */
export type SupportPriority = (typeof SUPPORT_PRIORITIES)[number];
/** Support ticket statuses. */
export const SUPPORT_STATUSES = ["open", "pending", "on_hold", "resolved", "closed"] as const;
/** Support ticket status. */
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

/** Who requested a ticket. */
export type RequesterScope = "users" | "members";

/** A support category with its SLA budget in hours. */
export interface SupportCategory {
  id: string;
  name: string;
  slaHours: number;
}

/** A support ticket as exposed to callers. */
export interface SupportTicket {
  id: string;
  ticketNumber: string;
  subject: string;
  categoryId: string;
  categoryName: string;
  priority: SupportPriority;
  status: SupportStatus;
  requesterUserId: string | null;
  requesterMemberId: string | null;
  requesterName: string;
  assigneeId: string | null;
  assigneeName: string | null;
  eventId: string | null;
  invoiceId: string | null;
  productId: string | null;
  slaDueAt: string | null;
  createdAt: string | null;
}

/** One message on a ticket. Internal messages are staff-only. */
export interface SupportMessage {
  id: string;
  ticketId: string;
  authorUserId: string | null;
  authorMemberId: string | null;
  authorName: string;
  body: string;
  isInternal: boolean;
  createdAt: string | null;
}

/** A ticket with its visible thread. */
export interface SupportThread {
  ticket: SupportTicket;
  messages: SupportMessage[];
}

/**
 * Computes the SLA deadline for a ticket created at `from`.
 * @param slaHours - category SLA budget in hours (must be positive).
 * @param from - creation instant.
 * @returns ISO 8601 UTC deadline with milliseconds.
 */
export function slaDueAt(slaHours: number, from: Date): string {
  return new Date(from.getTime() + slaHours * 3_600_000).toISOString();
}

/**
 * Loads a support category by id.
 * @returns the category, or `null` when missing.
 */
export async function getCategory(db: Db, id: string): Promise<SupportCategory | null> {
  const rows = await db.sql`SELECT * FROM support_categories WHERE id = ${id}`;
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    return null;
  }
  return { id: String(row.id), name: String(row.name), slaHours: toNumber(row.sla_hours) };
}

/**
 * Validates the optional relational links of a ticket.
 * @param t - module translator for error messages, or `undefined` for the English source keys.
 * @throws `notFound` when a supplied `event_id`, `product_id` or `invoice_id`
 * does not exist.
 */
export async function assertTicketLinks(
  db: Db,
  links: { eventId: string | null; productId: string | null; invoiceId: string | null },
  t?: Translator,
): Promise<void> {
  if (links.eventId) {
    const rows = await db.sql`SELECT id FROM events WHERE id = ${links.eventId}`;
    if (!rows.length) {
      throw new RpcError(RPC_ERRORS.notFound, msg(t, "Event not found"), { field: "eventId" });
    }
  }
  if (links.productId) {
    const rows = await db.sql`SELECT id FROM products WHERE id = ${links.productId}`;
    if (!rows.length) {
      throw new RpcError(RPC_ERRORS.notFound, msg(t, "Product not found"), { field: "productId" });
    }
  }
  if (links.invoiceId) {
    const rows = await db.sql`SELECT id FROM invoices WHERE id = ${links.invoiceId}`;
    if (!rows.length) {
      throw new RpcError(RPC_ERRORS.notFound, msg(t, "Invoice not found"), { field: "invoiceId" });
    }
  }
}

const ticketSelect = (db: Db) => db.sql`SELECT t.*, c.name AS category_name,
    COALESCE(ru.display_name, rm.display_name, '') AS requester_name,
    a.display_name AS assignee_name
  FROM support_tickets t JOIN support_categories c ON c.id = t.category_id
  LEFT JOIN users ru ON ru.id = t.requester_user_id
  LEFT JOIN members rm ON rm.id = t.requester_member_id
  LEFT JOIN users a ON a.id = t.assignee_id`;

function toTicket(r: Record<string, unknown>): SupportTicket {
  return {
    id: String(r.id),
    ticketNumber: String(r.ticket_number),
    subject: String(r.subject),
    categoryId: String(r.category_id),
    categoryName: String(r.category_name),
    priority: r.priority as SupportPriority,
    status: r.status as SupportStatus,
    requesterUserId: (r.requester_user_id as string | null) ?? null,
    requesterMemberId: (r.requester_member_id as string | null) ?? null,
    requesterName: String(r.requester_name),
    assigneeId: (r.assignee_id as string | null) ?? null,
    assigneeName: (r.assignee_name as string | null) ?? null,
    eventId: (r.event_id as string | null) ?? null,
    invoiceId: (r.invoice_id as string | null) ?? null,
    productId: (r.product_id as string | null) ?? null,
    slaDueAt: fromDbTime(r.sla_due_at),
    createdAt: fromDbTime(r.created_at),
  };
}

function toMessage(r: Record<string, unknown>): SupportMessage {
  return {
    id: String(r.id),
    ticketId: String(r.ticket_id),
    authorUserId: (r.author_user_id as string | null) ?? null,
    authorMemberId: (r.author_member_id as string | null) ?? null,
    authorName: String(r.author_name ?? ""),
    body: String(r.body),
    isInternal: Number(r.is_internal) === 1,
    createdAt: fromDbTime(r.created_at),
  };
}

/**
 * Loads one ticket by id.
 * @returns the ticket, or `null` when missing.
 */
export async function getTicket(db: Db, id: string): Promise<SupportTicket | null> {
  const rows = await db.sql`${ticketSelect(db)} WHERE t.id = ${id}`;
  return rows[0] ? toTicket(rows[0] as Record<string, unknown>) : null;
}

/**
 * Returns true when the caller may see this ticket: the requester (either
 * scope), or any staff caller. Callers must still pass the grant check in the
 * RPC layer; this is the row-level isolation rule.
 * @param scope - caller identity scope.
 * @param ownerId - caller owner id.
 * @param ticket - ticket to test.
 */
export function canSeeTicket(scope: RequesterScope, ownerId: string, ticket: SupportTicket): boolean {
  if (scope === "users") {
    return true;
  }
  return ticket.requesterMemberId === ownerId;
}

/** Filters for {@link listTickets}. */
export interface TicketFilter extends CursorPage {
  /** Staff only: restrict to tickets assigned to this user. */
  assigneeId?: string | undefined;
  /** Staff only: restrict to unassigned, non-closed tickets (the queue). */
  queueOnly?: boolean | undefined;
  status?: SupportStatus | undefined;
  categoryId?: string | undefined;
}

/**
 * Lists tickets newest first with cursor pagination. Members are always
 * restricted to their own tickets, regardless of the supplied filters.
 * @param scope - caller identity scope.
 * @param ownerId - caller owner id (members see only their own tickets).
 * @param t - module translator for the cursor error, or `undefined` for the English source key.
 * @returns `{ items, nextCursor, total }`.
 */
export async function listTickets(
  db: Db,
  scope: RequesterScope,
  ownerId: string,
  f: TicketFilter,
  t?: Translator,
) {
  const cursor = decodeCursor(f.cursor, t);
  const where = db.sql`WHERE 1 = 1
    ${scope === "members" ? db.sql`AND t.requester_member_id = ${ownerId}` : db.sql``}
    ${f.assigneeId ? db.sql`AND t.assignee_id = ${f.assigneeId}` : db.sql``}
    ${f.queueOnly ? db.sql`AND t.assignee_id IS NULL AND t.status NOT IN ('resolved', 'closed')` : db.sql``}
    ${f.status ? db.sql`AND t.status = ${f.status}` : db.sql``}
    ${f.categoryId ? db.sql`AND t.category_id = ${f.categoryId}` : db.sql``}
    ${cursor ? db.sql`AND (t.created_at < ${toDbTime(new Date(cursor.createdAt))} OR (t.created_at = ${toDbTime(new Date(cursor.createdAt))} AND t.id < ${cursor.id}))` : db.sql``}`;
  // Fetch one extra row: a full page proves nothing about exhaustion, the extra row does.
  const rows = await db.sql`${ticketSelect(db)} ${where}
    ORDER BY t.created_at DESC, t.id DESC LIMIT ${f.limit + 1}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM support_tickets t ${where}`;
  const page = (rows as Record<string, unknown>[]).map(toTicket);
  const items = page.slice(0, f.limit);
  return { items, nextCursor: nextCursorFor(page, f.limit), total: toNumber(count?.n) };
}

/** Input for {@link createTicket}. */
export interface CreateTicketInput {
  subject: string;
  categoryId: string;
  priority: SupportPriority;
  body: string;
  eventId: string | null;
  productId: string | null;
  invoiceId: string | null;
}

/**
 * Creates a ticket for the caller and stores the opening message. The SLA
 * deadline is `created_at + category.sla_hours`; the ticket number is
 * `SUP-NNNN` (unique, allocated with a bounded retry).
 * @param scope - requester identity scope.
 * @param ownerId - requester owner id.
 * @param t - module translator for error messages, or `undefined` for the English source keys.
 * @returns the stored ticket.
 * @throws `notFound` for an unknown category or a dangling link.
 */
export async function createTicket(
  db: Db,
  scope: RequesterScope,
  ownerId: string,
  input: CreateTicketInput,
  t?: Translator,
): Promise<SupportTicket> {
  const category = await getCategory(db, input.categoryId);
  if (!category) {
    throw new RpcError(RPC_ERRORS.notFound, msg(t, "Support category not found"), { field: "categoryId" });
  }
  await assertTicketLinks(
    db,
    { eventId: input.eventId, productId: input.productId, invoiceId: input.invoiceId },
    t,
  );
  let ticketNumber = "";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = `SUP-${String(1000 + Math.floor(Math.random() * 9000))}`;
    const clash = await db.sql`SELECT id FROM support_tickets WHERE ticket_number = ${candidate}`;
    if (!clash.length) {
      ticketNumber = candidate;
      break;
    }
  }
  if (!ticketNumber) {
    throw new RpcError(RPC_ERRORS.conflict, msg(t, "Could not allocate a ticket number"));
  }
  const id = newId();
  const now = new Date();
  const due = slaDueAt(category.slaHours, now);
  await db.sql.begin(async (tx) => {
    await tx`INSERT INTO support_tickets (id, ticket_number, subject, category_id, priority, status,
        requester_user_id, requester_member_id, event_id, invoice_id, product_id, sla_due_at, created_at)
      VALUES (${id}, ${ticketNumber}, ${input.subject}, ${input.categoryId}, ${input.priority}, 'open',
        ${scope === "users" ? ownerId : null}, ${scope === "members" ? ownerId : null},
        ${input.eventId}, ${input.invoiceId}, ${input.productId}, ${toDbTime(new Date(due))}, ${toDbTime(now)})`;
    await tx`INSERT INTO support_messages (id, ticket_id, author_user_id, author_member_id, body, is_internal, created_at)
      VALUES (${newId()}, ${id}, ${scope === "users" ? ownerId : null}, ${scope === "members" ? ownerId : null},
        ${input.body}, 0, ${toDbTime(now)})`;
  });
  const ticket = await getTicket(db, id);
  if (!ticket) {
    throw new Error("Ticket vanished after create");
  }
  return ticket;
}

/**
 * Lists the messages of a ticket, oldest first. Internal messages are omitted
 * for member callers.
 * @param includeInternal - true for staff callers, false for members.
 */
export async function listMessages(
  db: Db,
  ticketId: string,
  includeInternal: boolean,
): Promise<SupportMessage[]> {
  const rows = await db.sql`SELECT m.*,
      COALESCE(u.display_name, mb.display_name, '') AS author_name
    FROM support_messages m
    LEFT JOIN users u ON u.id = m.author_user_id
    LEFT JOIN members mb ON mb.id = m.author_member_id
    WHERE m.ticket_id = ${ticketId}
    ${includeInternal ? db.sql`` : db.sql`AND m.is_internal = 0`}
    ORDER BY m.created_at ASC, m.id ASC`;
  return (rows as Record<string, unknown>[]).map(toMessage);
}

/**
 * Loads a ticket with its visible thread.
 * @param includeInternal - true for staff callers, false for members.
 * @returns the thread, or `null` when the ticket is missing.
 */
export async function getThread(
  db: Db,
  ticketId: string,
  includeInternal: boolean,
): Promise<SupportThread | null> {
  const ticket = await getTicket(db, ticketId);
  if (!ticket) {
    return null;
  }
  return { ticket, messages: await listMessages(db, ticketId, includeInternal) };
}

/** Input for {@link addMessage}. */
export interface AddMessageInput {
  ticketId: string;
  body: string;
  /** Staff-only flag; members may never send internal notes. */
  isInternal: boolean;
}

/**
 * Appends a message to a ticket. A reply to a `resolved`/`closed` ticket
 * reopens it to `open` so the requester is never answered into a dead ticket.
 * @param scope - author identity scope.
 * @param ownerId - author owner id.
 * @param t - module translator for error messages, or `undefined` for the English source keys.
 * @returns the stored message.
 * @throws `notFound` when the ticket is missing, `forbidden` when a member
 * tries to send an internal note.
 */
export async function addMessage(
  db: Db,
  scope: RequesterScope,
  ownerId: string,
  input: AddMessageInput,
  t?: Translator,
): Promise<SupportMessage> {
  if (input.isInternal && scope !== "users") {
    throw new RpcError(RPC_ERRORS.forbidden, msg(t, "Members cannot send internal notes"));
  }
  const ticket = await getTicket(db, input.ticketId);
  if (!ticket) {
    throw new RpcError(RPC_ERRORS.notFound, msg(t, "Ticket not found"));
  }
  const id = newId();
  const now = toDbTime(new Date());
  await db.sql.begin(async (tx) => {
    await tx`INSERT INTO support_messages (id, ticket_id, author_user_id, author_member_id, body, is_internal, created_at)
      VALUES (${id}, ${input.ticketId}, ${scope === "users" ? ownerId : null},
        ${scope === "members" ? ownerId : null}, ${input.body}, ${input.isInternal ? 1 : 0}, ${now})`;
    if (ticket.status === "resolved" || ticket.status === "closed") {
      await tx`UPDATE support_tickets SET status = 'open' WHERE id = ${input.ticketId}`;
    }
  });
  const rows = await db.sql`SELECT m.*, COALESCE(u.display_name, mb.display_name, '') AS author_name
    FROM support_messages m LEFT JOIN users u ON u.id = m.author_user_id
    LEFT JOIN members mb ON mb.id = m.author_member_id WHERE m.id = ${id}`;
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    throw new Error("Message vanished after insert");
  }
  return toMessage(row);
}

/**
 * Assigns a ticket to a staff user.
 * @param t - module translator for error messages, or `undefined` for the English source keys.
 * @returns the updated ticket.
 * @throws `notFound` when the ticket or the assignee user is missing.
 */
export async function assignTicket(
  db: Db,
  ticketId: string,
  assigneeId: string,
  t?: Translator,
): Promise<SupportTicket> {
  const ticket = await getTicket(db, ticketId);
  if (!ticket) {
    throw new RpcError(RPC_ERRORS.notFound, msg(t, "Ticket not found"));
  }
  const users = await db.sql`SELECT id FROM users WHERE id = ${assigneeId}`;
  if (!users.length) {
    throw new RpcError(RPC_ERRORS.notFound, msg(t, "Assignee user not found"), { field: "assigneeId" });
  }
  await db.sql`UPDATE support_tickets SET assignee_id = ${assigneeId} WHERE id = ${ticketId}`;
  const updated = await getTicket(db, ticketId);
  if (!updated) {
    throw new Error("Ticket vanished after assign");
  }
  return updated;
}

/**
 * Changes a ticket's status.
 * @param t - module translator for error messages, or `undefined` for the English source keys.
 * @returns the updated ticket.
 * @throws `notFound` when the ticket is missing.
 */
export async function setTicketStatus(
  db: Db,
  ticketId: string,
  status: SupportStatus,
  t?: Translator,
): Promise<SupportTicket> {
  const ticket = await getTicket(db, ticketId);
  if (!ticket) {
    throw new RpcError(RPC_ERRORS.notFound, msg(t, "Ticket not found"));
  }
  await db.sql`UPDATE support_tickets SET status = ${status} WHERE id = ${ticketId}`;
  const updated = await getTicket(db, ticketId);
  if (!updated) {
    throw new Error("Ticket vanished after status change");
  }
  return updated;
}
