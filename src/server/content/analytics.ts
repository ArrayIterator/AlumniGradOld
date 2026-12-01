/**
 * First-party analytics: privacy-friendly `analytics_daily` aggregation (migration 0002),
 * module overview counts and CSV export. No third-party tracker is involved and no
 * per-visitor rows are ever stored here.
 */
import { type Db, toNumber } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import { translateModuleMessage } from "./careers";

/** One aggregated metric value for one day. */
export interface DailyMetric {
  date: string;
  metric: string;
  value: number;
}

/** Counts of the main entities, for the overview dashboard. */
export interface AnalyticsOverview {
  users: number;
  members: number;
  articles: number;
  publishedArticles: number;
  events: number;
  jobs: number;
  businesses: number;
  campaigns: number;
  donations: number;
  donationTotal: number;
  newsletters: number;
  newslettersSent: number;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates a `YYYY-MM-DD` date argument.
 * @param db - database handle, used only to resolve the translated error message.
 * @param locale - effective locale for error messages.
 * @throws `invalidParams` for a malformed date.
 */
export async function parseReportDate(
  db: Db,
  value: string | null,
  field: string,
  locale?: string,
): Promise<string | null> {
  if (value === null) {
    return null;
  }
  if (!DATE_PATTERN.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "analytics.invalidDate", locale, { field }),
      { field },
    );
  }
  return value;
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Reads daily metrics for a date range from `analytics_daily`. When the table is absent
 * (migration 0002 not applied), falls back to aggregating `audit_logs` by day so reporting
 * still works on older installs.
 * @param from - inclusive start day (`YYYY-MM-DD`); defaults to 30 days ago.
 * @param to - inclusive end day; defaults to today.
 * @param metric - optional single metric to filter by.
 */
export async function dailyMetrics(
  db: Db,
  from: string | null,
  to: string | null,
  metric?: string | undefined,
  locale?: string,
): Promise<DailyMetric[]> {
  const end = to ?? isoDay(new Date());
  const start = from ?? isoDay(new Date(Date.now() - 29 * 86_400_000));
  if (start > end) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "analytics.invalidRange", locale),
      { field: "from" },
    );
  }
  try {
    const rows = await db.sql`SELECT date, metric, value FROM analytics_daily
      WHERE date >= ${start} AND date <= ${end}
      ${metric ? db.sql`AND metric = ${metric}` : db.sql``}
      ORDER BY date ASC, metric ASC`;
    return (rows as Record<string, unknown>[]).map((r) => ({
      date: String(r.date),
      metric: String(r.metric),
      value: toNumber(r.value),
    }));
  } catch {
    // Fallback: aggregate audit activity per day (metric = action name).
    const rows = await db.sql`SELECT SUBSTR(created_at, 1, 10) AS date, action AS metric, COUNT(*) AS value
      FROM audit_logs WHERE SUBSTR(created_at, 1, 10) >= ${start} AND SUBSTR(created_at, 1, 10) <= ${end}
      ${metric ? db.sql`AND action = ${metric}` : db.sql``}
      GROUP BY date, metric ORDER BY date ASC, metric ASC`;
    return (rows as Record<string, unknown>[]).map((r) => ({
      date: String(r.date),
      metric: String(r.metric),
      value: toNumber(r.value),
    }));
  }
}

/** Counts every main entity for the overview dashboard. */
export async function overviewCounts(db: Db): Promise<AnalyticsOverview> {
  const one = async (query: unknown): Promise<number> => {
    const rows = (await query) as Record<string, unknown>[];
    const [row] = rows;
    return toNumber(row?.n);
  };
  const [
    users,
    members,
    articles,
    publishedArticles,
    events,
    jobs,
    businesses,
    campaigns,
    donations,
    donationTotal,
    newsletters,
    newslettersSent,
  ] = await Promise.all([
    one(db.sql`SELECT COUNT(*) AS n FROM users`),
    one(db.sql`SELECT COUNT(*) AS n FROM members`),
    one(db.sql`SELECT COUNT(*) AS n FROM articles`),
    one(db.sql`SELECT COUNT(*) AS n FROM articles WHERE status = 'published'`),
    one(db.sql`SELECT COUNT(*) AS n FROM events`),
    one(db.sql`SELECT COUNT(*) AS n FROM jobs`),
    one(db.sql`SELECT COUNT(*) AS n FROM businesses`),
    one(db.sql`SELECT COUNT(*) AS n FROM campaigns`),
    one(db.sql`SELECT COUNT(*) AS n FROM donations`),
    one(db.sql`SELECT COALESCE(SUM(amount), 0) AS n FROM donations`),
    one(db.sql`SELECT COUNT(*) AS n FROM newsletters`),
    one(db.sql`SELECT COUNT(*) AS n FROM newsletters WHERE status = 'sent'`),
  ]);
  return {
    users,
    members,
    articles,
    publishedArticles,
    events,
    jobs,
    businesses,
    campaigns,
    donations,
    donationTotal,
    newsletters,
    newslettersSent,
  };
}

/**
 * Escapes one CSV field per RFC 4180: fields containing a comma, quote, CR or LF are
 * wrapped in double quotes and inner quotes are doubled.
 */
export function csvField(value: string | number | null): string {
  const text = value === null ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Builds a CSV document from header + rows. */
export function toCsv(header: string[], rows: (string | number | null)[][]): string {
  const lines = [header.map(csvField).join(",")];
  for (const row of rows) {
    lines.push(row.map(csvField).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

/**
 * Exports the analytics report as a CSV string: one `overview` section followed by the
 * daily metrics for the requested range.
 */
export async function exportAnalyticsCsv(
  db: Db,
  from: string | null,
  to: string | null,
): Promise<{ csv: string; generatedAt: string }> {
  const overview = await overviewCounts(db);
  const daily = await dailyMetrics(db, from, to);
  const generatedAt = new Date().toISOString();
  const overviewRows: (string | number | null)[][] = Object.entries(overview).map(([k, v]) => [
    "overview",
    k,
    v,
  ]);
  const dailyRows: (string | number | null)[][] = daily.map((d) => ["daily", d.date, d.metric, d.value]);
  const csv =
    toCsv(["section", "metric", "value"], overviewRows) +
    toCsv(["section", "date", "metric", "value"], dailyRows);
  return { csv, generatedAt };
}
