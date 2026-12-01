/**
 * Timezone-aware date formatting for the production client.
 *
 * All timestamps arrive as ISO 8601 UTC; display resolves through the same
 * hierarchy as the server (`src/shared/timezones.ts`): the account's personal
 * override wins, then the institutional default, then `Asia/Jakarta`. The
 * rendered string always carries an explicit timezone label (e.g. `WIB`) so a
 * reader can never mistake a zoned time for UTC.
 */
import {
  DEFAULT_TIMEZONE,
  formatInTimezone,
  getTimezoneOffset,
  isValidTimezone,
  resolveTimezone,
} from "../../shared/timezones";

/** Account + site timezone inputs for display resolution. */
export interface DisplayTimezone {
  /** Personal override of the signed-in user, if any. */
  userTimezone?: string | null;
  /** Personal override of the signed-in member, if any. */
  memberTimezone?: string | null;
  /** Institutional default timezone from settings. */
  defaultTimezone?: string | null;
}

/**
 * Resolves the effective display timezone for an account.
 * @param input - user / member override and institutional default.
 * @returns the first valid IANA identifier in the hierarchy, or `Asia/Jakarta`.
 */
export function displayTimezone(input: DisplayTimezone = {}): string {
  return resolveTimezone(input.userTimezone, input.memberTimezone, input.defaultTimezone);
}

/**
 * Formats an ISO 8601 instant in the effective timezone, with a timezone label.
 * @param iso - ISO 8601 instant; empty or unparseable input renders as `—`.
 * @param input - timezone hierarchy inputs.
 * @param locale - BCP 47 locale for month/day names; defaults to `id-ID`.
 * @returns the formatted date-time, e.g. `1 Des 2026, 15.30 WIB`.
 */
export function formatDateTime(
  iso: string | null | undefined,
  input: DisplayTimezone = {},
  locale = "id-ID",
): string {
  if (iso === null || iso === undefined || iso.length === 0) {
    return "—";
  }
  try {
    return formatInTimezone(iso, displayTimezone(input), locale);
  } catch {
    return "—";
  }
}

/**
 * Formats an ISO 8601 instant as a date only, in the effective timezone.
 * @param iso - ISO 8601 instant; empty or unparseable input renders as `—`.
 * @param input - timezone hierarchy inputs.
 * @param locale - BCP 47 locale; defaults to `id-ID`.
 * @returns the formatted date, e.g. `1 Des 2026`.
 */
export function formatDate(
  iso: string | null | undefined,
  input: DisplayTimezone = {},
  locale = "id-ID",
): string {
  if (iso === null || iso === undefined || iso.length === 0) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  const zone = displayTimezone(input);
  if (!isValidTimezone(zone)) {
    return "—";
  }
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: zone }).format(date);
}

/**
 * Renders the UTC offset label for a timezone at a given instant.
 * @param timeZone - IANA identifier; invalid input falls back to the default zone.
 * @param date - instant to evaluate; defaults to now.
 * @returns e.g. `UTC+07:00 (Asia/Jakarta)`.
 */
export function timezoneLabel(timeZone: string = DEFAULT_TIMEZONE, date: Date = new Date()): string {
  const zone = isValidTimezone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  return `UTC${getTimezoneOffset(zone, date)} (${zone})`;
}
