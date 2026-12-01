/** Read models for the public events and agenda pages. */
import { join } from "node:path";
import { createTranslator, type TranslationBundle } from "../../shared/theme";
import { DEFAULT_TIMEZONE, resolveTimezone } from "../../shared/timezones";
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

/** Core locale bundles, cached (bundle files change only on deploy). */
const bundleCache = new Map<string, TranslationBundle>();

/** Reads one core `<locale>.json` bundle; missing or malformed files yield an empty bundle. */
async function loadCoreBundle(lang: string): Promise<TranslationBundle> {
  const cached = bundleCache.get(lang);
  if (cached) {
    return cached;
  }
  let bundle: TranslationBundle = {};
  try {
    const file = Bun.file(join(import.meta.dir, "../../../locales", `${lang}.json`));
    if (await file.exists()) {
      const parsed: unknown = await file.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof value === "string") {
            bundle[key] = value;
          }
        }
      }
    }
  } catch {
    bundle = {};
  }
  bundleCache.set(lang, bundle);
  return bundle;
}

/**
 * Renders the "from price" label through the gettext layer: the core bundle wins
 * when it carries the key, otherwise the built-in Indonesian fallback applies.
 * @returns `""` for free events.
 */
export async function priceLabel(price: number, lang: string): Promise<string> {
  if (price <= 0) {
    return "";
  }
  const bundle = await loadCoreBundle(lang);
  const translator = createTranslator({
    locale: lang,
    defaultLocale: lang,
    // The file bundle wins when it carries the key; the inline entry only fills the
    // gap until the key lands in `locales/id.json` (see MEMORY.md i18n spec).
    coreBundle: {
      [lang]: {
        "From {{price}}": lang === "id" ? "Mulai dari {{price}}" : "From {{price}}",
        ...bundle,
      },
    },
  });
  return translator.translate("From {{price}}", { price: formatPrice(price, lang) });
}

const EVENT_SELECT = (db: Db) => db.sql`
  SELECT e.*, m.storage_path AS cover_path, m.is_public AS cover_is_public,
    (SELECT MIN(tt.price) FROM ticket_tiers tt WHERE tt.event_id = e.id) AS min_price,
    (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status <> 'revoked') AS registered
  FROM events e LEFT JOIN media m ON m.id = e.cover_media_id`;

async function toEvent(r: Record<string, unknown>, lang: string): Promise<PublicEvent> {
  const price = toNumber(r.min_price);
  const slug = String(r.slug);
  const coverPath = (r.cover_path as string | null) ?? null;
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
    price_label: await priceLabel(price, lang),
    // Private covers are never exposed to the public: only public media get a URL.
    cover: coverPath !== null && Number(r.cover_is_public) === 1 ? `/attachments/${coverPath}` : "",
    url: `/events/${slug}`,
  };
}

/** Upcoming published events, soonest first. */
export async function upcomingEvents(db: Db, lang: string, limit = 24): Promise<PublicEvent[]> {
  const rows =
    await db.sql`${EVENT_SELECT(db)} WHERE e.status = 'published' AND e.starts_at >= ${toDbTime(new Date())}
    ORDER BY e.starts_at ASC LIMIT ${limit}`;
  return Promise.all((rows as Record<string, unknown>[]).map((r) => toEvent(r, lang)));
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

/**
 * Upcoming public agenda entries, with month labels rendered in the caller's timezone.
 * @param timeZone - IANA timezone for the month label (defaults to the institutional default).
 */
export async function upcomingAgenda(
  db: Db,
  lang: string,
  limit = 60,
  timeZone: string = DEFAULT_TIMEZONE,
): Promise<PublicAgendaItem[]> {
  const rows =
    await db.sql`SELECT * FROM agendas WHERE visibility = 'public' AND ends_at >= ${toDbTime(new Date())}
    ORDER BY starts_at ASC LIMIT ${limit}`;
  const zone = resolveTimezone(timeZone);
  const month = new Intl.DateTimeFormat(lang, { month: "long", year: "numeric", timeZone: zone });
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
