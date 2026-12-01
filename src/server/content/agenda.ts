/**
 * Agenda storage, IANA timezone rendering and `.ics` export.
 *
 * Security invariants: all timestamps are stored and transmitted as ISO 8601 UTC;
 * `rrule` values are validated against a strict recurrence grammar before storage
 * (a stored rrule is copied verbatim into the `.ics` feed, so it must never carry
 * free-form text); `.ics` text fields are escaped per RFC 5545.
 */

import type { Translator } from "../../shared/theme";
import { formatIsoDuration, type IsoDuration } from "../../shared/timezones";
import { type Db, fromDbTime, newId, toDbTime, toNumber } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import { decodePageCursor, encodePageCursor } from "./forum";

/** Agenda user-facing strings (English source keys for `{{__ "..."}}`). */
export const AGENDA_STRINGS = {
  endsBeforeStart: "Invalid params: endsAt must not precede startsAt",
  invalidRrule: "Invalid params: rrule is malformed",
  invalidTimezone: "Invalid params: timezone is not a valid IANA identifier",
  invalidIsoDate: "Invalid params: {{field}} must be an ISO 8601 date",
} as const;

/** Indonesian translations of {@link AGENDA_STRINGS}, keyed by the English source key. */
export const AGENDA_STRINGS_ID: Record<string, string> = {
  "Invalid params: endsAt must not precede startsAt":
    "Parameter tidak valid: endsAt tidak boleh lebih awal dari startsAt",
  "Invalid params: rrule is malformed": "Parameter tidak valid: rrule tidak sesuai format",
  "Invalid params: timezone is not a valid IANA identifier":
    "Parameter tidak valid: timezone bukan identifier IANA yang valid",
  "Invalid params: {{field}} must be an ISO 8601 date":
    "Parameter tidak valid: {{field}} harus berupa tanggal ISO 8601",
};

/** Agenda entry kinds (see `agendas.kind` CHECK). */
export const AGENDA_KINDS = ["academic", "institutional", "organizational"] as const;
/** Agenda entry kind. */
export type AgendaKind = (typeof AGENDA_KINDS)[number];
/** Who may see an agenda entry. */
export const AGENDA_VISIBILITIES = ["public", "alumni", "members"] as const;
/** Agenda visibility. */
export type AgendaVisibility = (typeof AGENDA_VISIBILITIES)[number];

/** An agenda entry as exposed to the panel and the `.ics` feed. */
export interface AgendaItem {
  id: string;
  title: string;
  kind: AgendaKind;
  location: string | null;
  visibility: AgendaVisibility;
  /** ISO 8601 UTC start. */
  startsAt: string | null;
  /** ISO 8601 UTC end. */
  endsAt: string | null;
  /** Raw recurrence rule (e.g. `RRULE:FREQ=WEEKLY;INTERVAL=1`), or `null`. */
  rrule: string | null;
  /** ISO 8601 duration from start to end (e.g. `PT1H30M`). */
  duration: string | null;
  /** IANA timezone the local times below are rendered in. */
  timezone: string;
  /** Start rendered as wall time in {@link AgendaItem.timezone}. */
  localStart: string | null;
  /** End rendered as wall time in {@link AgendaItem.timezone}. */
  localEnd: string | null;
}

/**
 * Validates a recurrence rule: an optional `RRULE:` prefix, a `FREQ=` of
 * `DAILY`/`WEEKLY`/`MONTHLY`/`YEARLY`, then `KEY=VALUE` pairs only.
 * @param value - candidate rrule string.
 * @returns `true` when the value matches the recurrence grammar.
 */
export function isValidRrule(value: string): boolean {
  return /^(RRULE:)?FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;(INTERVAL|COUNT|UNTIL|BYDAY|BYMONTHDAY|BYMONTH)=[^;]+)*$/.test(
    value,
  );
}

/**
 * Computes the ISO 8601 duration between two instants.
 * @param startsAt - ISO 8601 UTC start.
 * @param endsAt - ISO 8601 UTC end.
 * @returns the duration (e.g. `P7D`, `PT1H30M`), or `null` when either instant is missing.
 * @throws {RangeError} when the end precedes the start.
 */
export function durationBetween(startsAt: string | null, endsAt: string | null): string | null {
  if (startsAt === null || endsAt === null) {
    return null;
  }
  const ms = new Date(endsAt).getTime() - new Date(startsAt).getTime();
  if (ms < 0) {
    throw new RangeError("endsAt precedes startsAt");
  }
  const totalSeconds = Math.floor(ms / 1000);
  const duration: IsoDuration = {
    weeks: 0,
    days: Math.floor(totalSeconds / 86400),
    hours: Math.floor(totalSeconds / 3600) % 24,
    minutes: Math.floor(totalSeconds / 60) % 60,
    seconds: totalSeconds % 60,
  };
  return formatIsoDuration(duration);
}

/**
 * Renders an instant as RFC 5545 basic-format wall time in a timezone
 * (`YYYYMMDDTHHMMSS`), honouring daylight saving time via `Intl`.
 * @param iso - ISO 8601 UTC instant.
 * @param timeZone - IANA identifier to render in.
 * @returns the wall-time string, for example `20261201T153000`.
 * @throws {RangeError} when the instant or timezone is invalid.
 */
export function zonedBasic(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid ISO 8601 date: ${iso}`);
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const map = new Map(parts.map((p) => [p.type, p.value]));
  const read = (type: Intl.DateTimeFormatPartTypes): string => {
    const value = map.get(type);
    if (value === undefined) {
      throw new RangeError(`Intl omitted ${type} for ${timeZone}.`);
    }
    return value;
  };
  return `${read("year")}${read("month")}${read("day")}T${read("hour")}${read("minute")}${read("second")}`;
}

/**
 * Renders an instant as RFC 5545 basic-format UTC (`YYYYMMDDTHHMMSSZ`).
 * @param iso - ISO 8601 UTC instant.
 * @returns the UTC string, for example `20261201T083000Z`.
 */
export function utcBasic(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid ISO 8601 date: ${iso}`);
  }
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

/**
 * Formats an instant as wall time in a timezone for display (`YYYY-MM-DD HH:mm`).
 * @param iso - ISO 8601 UTC instant, or `null`.
 * @param timeZone - IANA identifier to render in.
 * @returns the formatted wall time, or `null` when the instant is `null`.
 */
export function formatLocal(iso: string | null, timeZone: string): string | null {
  if (iso === null) {
    return null;
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const map = new Map(parts.map((p) => [p.type, p.value]));
  return `${map.get("year")}-${map.get("month")}-${map.get("day")} ${map.get("hour")}:${map.get("minute")}`;
}

function toItem(r: Record<string, unknown>, timeZone: string): AgendaItem {
  const startsAt = fromDbTime(r.starts_at);
  const endsAt = fromDbTime(r.ends_at);
  return {
    id: String(r.id),
    title: String(r.title),
    kind: r.kind as AgendaKind,
    location: (r.location as string | null) ?? null,
    visibility: r.visibility as AgendaVisibility,
    startsAt,
    endsAt,
    rrule: (r.rrule as string | null) ?? null,
    duration: durationBetween(startsAt, endsAt),
    timezone: timeZone,
    localStart: formatLocal(startsAt, timeZone),
    localEnd: formatLocal(endsAt, timeZone),
  };
}

/** Filters for {@link listAgendas}. */
export interface AgendaFilter {
  kind?: AgendaKind | undefined;
  visibility?: AgendaVisibility | undefined;
  limit: number;
  cursor?: string | null | undefined;
  timeZone: string;
}

/**
 * Lists agenda entries newest-start first with keyset pagination.
 * @param db - database handle.
 * @param f - optional kind/visibility filters, page size, cursor and render timezone.
 * @param t - optional translator for user-facing messages.
 * @returns the page of entries and the cursor for the next page (`null` at the end).
 */
export async function listAgendas(
  db: Db,
  f: AgendaFilter,
  t?: Translator,
): Promise<{ items: AgendaItem[]; nextCursor: string | null }> {
  const cursor = decodePageCursor(f.cursor ?? null, t);
  const where = db.sql`WHERE 1 = 1
    ${f.kind ? db.sql`AND kind = ${f.kind}` : db.sql``}
    ${f.visibility ? db.sql`AND visibility = ${f.visibility}` : db.sql``}
    ${
      cursor
        ? db.sql`AND (starts_at < ${toDbTime(new Date(cursor.t))}
          OR (starts_at = ${toDbTime(new Date(cursor.t))} AND id < ${cursor.id}))`
        : db.sql``
    }`;
  const rows = await db.sql`SELECT * FROM agendas ${where}
    ORDER BY starts_at DESC, id DESC LIMIT ${f.limit + 1}`;
  const items = (rows as Record<string, unknown>[]).map((r) => toItem(r, f.timeZone));
  const hasMore = items.length > f.limit;
  const page = hasMore ? items.slice(0, f.limit) : items;
  const last = page[page.length - 1];
  return {
    items: page,
    nextCursor: hasMore && last?.startsAt ? encodePageCursor(last.startsAt, last.id) : null,
  };
}

/** Filters for {@link upcomingAgendas}. */
export interface UpcomingFilter {
  kind?: AgendaKind | undefined;
  visibility?: AgendaVisibility | undefined;
  limit: number;
  from?: Date | undefined;
  timeZone: string;
}

/**
 * Lists agenda entries starting at or after `from`, soonest first.
 * @param db - database handle.
 * @param f - optional kind/visibility filters, page size, lower bound and render timezone.
 * @returns upcoming entries in chronological order (no pagination: capped by `limit`).
 */
export async function upcomingAgendas(db: Db, f: UpcomingFilter): Promise<AgendaItem[]> {
  const from = f.from ?? new Date();
  const rows = await db.sql`SELECT * FROM agendas
    WHERE starts_at >= ${toDbTime(from)}
    ${f.kind ? db.sql`AND kind = ${f.kind}` : db.sql``}
    ${f.visibility ? db.sql`AND visibility = ${f.visibility}` : db.sql``}
    ORDER BY starts_at ASC, id ASC LIMIT ${f.limit}`;
  return (rows as Record<string, unknown>[]).map((r) => toItem(r, f.timeZone));
}

/** Input for {@link createAgenda}. */
export interface AgendaInput {
  title: string;
  kind: AgendaKind;
  startsAt: string;
  endsAt: string;
  location: string | null;
  visibility: AgendaVisibility;
  rrule: string | null;
}

/**
 * Inserts an agenda entry.
 * @param db - database handle.
 * @param input - validated entry fields.
 * @param timeZone - IANA timezone to render the returned local times in.
 * @param t - optional translator for user-facing messages.
 * @returns the created entry.
 * @throws {RpcError} `invalidParams` when the end precedes the start or the rrule is malformed.
 */
export async function createAgenda(
  db: Db,
  input: AgendaInput,
  timeZone: string,
  t?: Translator,
): Promise<AgendaItem> {
  if (new Date(input.endsAt).getTime() < new Date(input.startsAt).getTime()) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      t?.translate(AGENDA_STRINGS.endsBeforeStart) ?? AGENDA_STRINGS.endsBeforeStart,
      { field: "endsAt" },
    );
  }
  if (input.rrule !== null && !isValidRrule(input.rrule)) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      t?.translate(AGENDA_STRINGS.invalidRrule) ?? AGENDA_STRINGS.invalidRrule,
      { field: "rrule" },
    );
  }
  const id = newId();
  await db.sql`INSERT INTO agendas (id, title, kind, starts_at, ends_at, location, visibility, rrule)
    VALUES (${id}, ${input.title}, ${input.kind}, ${toDbTime(new Date(input.startsAt))},
    ${toDbTime(new Date(input.endsAt))}, ${input.location}, ${input.visibility}, ${input.rrule})`;
  const [row] = await db.sql`SELECT * FROM agendas WHERE id = ${id}`;
  if (!row) {
    throw new Error("Agenda entry vanished after create");
  }
  return toItem(row as Record<string, unknown>, timeZone);
}

/** Escapes text for an RFC 5545 property value. */
export function escapeIcsText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Options for {@link toIcs}. */
export interface IcsOptions {
  /** IANA timezone for `DTSTART`/`DTEND` (`TZID` parameter). */
  timeZone: string;
  /** Domain used in `UID` values, for example the site host. */
  uidDomain: string;
  /** Calendar display name. */
  calendarName?: string | undefined;
}

/**
 * Renders agenda entries as an RFC 5545 `.ics` calendar.
 *
 * `DTSTAMP` is UTC (`…Z`); `DTSTART`/`DTEND` carry the resolved `TZID` with local
 * wall time, and a stored recurrence rule is emitted verbatim as `RRULE`
 * (it was validated on save, see {@link isValidRrule}).
 * @param items - entries to export.
 * @param opts - timezone, UID domain and optional calendar name.
 * @returns the `.ics` document with CRLF line endings.
 */
export function toIcs(items: AgendaItem[], opts: IcsOptions): string {
  const stamp = utcBasic(new Date().toISOString());
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//AlumniGrad//Agenda//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...(opts.calendarName ? [`X-WR-CALNAME:${escapeIcsText(opts.calendarName)}`] : []),
  ];
  for (const item of items) {
    if (item.startsAt === null || item.endsAt === null) {
      continue;
    }
    lines.push(
      "BEGIN:VEVENT",
      `UID:${item.id}@${opts.uidDomain}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${opts.timeZone}:${zonedBasic(item.startsAt, opts.timeZone)}`,
      `DTEND;TZID=${opts.timeZone}:${zonedBasic(item.endsAt, opts.timeZone)}`,
      `SUMMARY:${escapeIcsText(item.title)}`,
    );
    if (item.location) {
      lines.push(`LOCATION:${escapeIcsText(item.location)}`);
    }
    if (item.rrule) {
      lines.push(`RRULE:${item.rrule.replace(/^RRULE:/, "")}`);
    }
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.join("\r\n")}\r\n`;
}

/** Counts agenda entries (used by tests and the panel). */
export async function countAgendas(db: Db): Promise<number> {
  const [row] = await db.sql`SELECT COUNT(*) AS n FROM agendas`;
  return toNumber(row?.n);
}
