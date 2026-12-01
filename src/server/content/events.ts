/** Read models for the public events and agenda pages. */
import { type Db, fromDbTime, toDbTime, toNumber } from "../db";

/** Event as rendered by `events.hbs` / `event.hbs`. */
export interface PublicEvent {
  slug: string;
  title: string;
  summary: string;
  start: string | null;
  end: string | null;
  venue: string;
  address: string;
  lat: number | null;
  lng: number | null;
  audience: string;
  capacity: number;
  registered: number;
  price: number;
  price_label: string;
  cover: string;
  url: string;
}

/** Formats an amount in whole rupiah (IDR has no minor unit). */
export const formatPrice = (amount: number, lang: string): string =>
  new Intl.NumberFormat(lang, { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(
    amount,
  );

const EVENT_SELECT = (db: Db) => db.sql`
  SELECT e.*,
    (SELECT MIN(tt.price) FROM ticket_tiers tt WHERE tt.event_id = e.id) AS min_price,
    (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status <> 'revoked') AS registered
  FROM events e`;

function toEvent(r: Record<string, unknown>, lang: string): PublicEvent {
  const price = toNumber(r.min_price);
  const slug = String(r.slug);
  return {
    slug,
    title: String(r.title),
    summary: (r.summary as string | null) ?? "",
    start: fromDbTime(r.starts_at),
    end: fromDbTime(r.ends_at),
    venue: (r.venue as string | null) ?? "",
    address: (r.address as string | null) ?? "",
    lat: r.latitude === null ? null : Number(r.latitude),
    lng: r.longitude === null ? null : Number(r.longitude),
    audience: String(r.audience),
    capacity: toNumber(r.capacity),
    registered: toNumber(r.registered),
    price,
    price_label: price > 0 ? `From ${formatPrice(price, lang)}` : "",
    cover: "",
    url: `/events/${slug}`,
  };
}

/** Upcoming published events, soonest first. */
export async function upcomingEvents(db: Db, lang: string, limit = 24): Promise<PublicEvent[]> {
  const rows =
    await db.sql`${EVENT_SELECT(db)} WHERE e.status = 'published' AND e.starts_at >= ${toDbTime(new Date())}
    ORDER BY e.starts_at ASC LIMIT ${limit}`;
  return (rows as Record<string, unknown>[]).map((r) => toEvent(r, lang));
}

/** A published or closed event by slug. */
export async function findEvent(db: Db, slug: string, lang: string): Promise<PublicEvent | null> {
  const rows =
    await db.sql`${EVENT_SELECT(db)} WHERE e.slug = ${slug} AND e.status IN ('published', 'closed')`;
  return rows[0] ? toEvent(rows[0], lang) : null;
}

/** Agenda entry as rendered by `agenda.hbs`. */
export interface PublicAgendaItem {
  title: string;
  kind: string;
  start: string | null;
  end: string | null;
  location: string;
  recurrence: string;
  month_label: string;
}

/** Upcoming public agenda entries. */
export async function upcomingAgenda(db: Db, lang: string, limit = 60): Promise<PublicAgendaItem[]> {
  const rows =
    await db.sql`SELECT * FROM agendas WHERE visibility = 'public' AND ends_at >= ${toDbTime(new Date())}
    ORDER BY starts_at ASC LIMIT ${limit}`;
  const month = new Intl.DateTimeFormat(lang, { month: "long", year: "numeric", timeZone: "UTC" });
  return (rows as Record<string, unknown>[]).map((r) => {
    const start = fromDbTime(r.starts_at);
    return {
      title: String(r.title),
      kind: String(r.kind),
      start,
      end: fromDbTime(r.ends_at),
      location: (r.location as string | null) ?? "",
      recurrence: (r.rrule as string | null) ?? "",
      month_label: start ? month.format(new Date(start)) : "",
    };
  });
}
