/**
 * IANA timezone catalog and ISO 8601 timezone / duration helpers.
 *
 * The catalog is the reference dataset for timezone governance (SKILL.md §3): every
 * timestamp is stored and transmitted in ISO 8601 UTC, and display formatting resolves
 * through the hierarchy institutional default → user override → member override.
 * Offsets below are the standard-time representative offset for each zone; zones that
 * observe daylight saving time shift by one hour for part of the year, so never use the
 * catalog offset for arithmetic — use {@link getTimezoneOffset} for a given instant, or
 * `Intl.DateTimeFormat` with an explicit `timeZone`.
 */

/** Geographic region a timezone belongs to, used for grouping in pickers. */
export type TimezoneRegion = "Africa" | "America" | "Asia" | "Australia" | "Europe" | "Pacific" | "UTC";

/**
 * One entry of the IANA timezone catalog.
 */
export interface TimezoneEntry {
  /** IANA identifier, for example `Asia/Jakarta`. */
  id: string;
  /** Representative standard-time UTC offset, for example `+07:00`. */
  offset: string;
  /** Geographic region the zone belongs to. */
  region: TimezoneRegion;
  /** Principal city shown in pickers, for example `Jakarta`. */
  city: string;
  /** Display label, for example `(UTC+07:00) Jakarta — Asia/Jakarta`. */
  label: string;
}

/** Institutional default timezone (WIB, Jakarta). */
export const DEFAULT_TIMEZONE = "Asia/Jakarta";

/** IANA timezone catalog, sorted by region then identifier. */
export const TIMEZONES: readonly TimezoneEntry[] = [
  { id: "UTC", offset: "+00:00", region: "UTC", city: "UTC", label: "(UTC+00:00) UTC — UTC" },
  {
    id: "Africa/Cairo",
    offset: "+02:00",
    region: "Africa",
    city: "Cairo",
    label: "(UTC+02:00) Cairo — Africa/Cairo",
  },
  {
    id: "Africa/Johannesburg",
    offset: "+02:00",
    region: "Africa",
    city: "Johannesburg",
    label: "(UTC+02:00) Johannesburg — Africa/Johannesburg",
  },
  {
    id: "America/Chicago",
    offset: "-06:00",
    region: "America",
    city: "Chicago",
    label: "(UTC-06:00) Chicago — America/Chicago",
  },
  {
    id: "America/Denver",
    offset: "-07:00",
    region: "America",
    city: "Denver",
    label: "(UTC-07:00) Denver — America/Denver",
  },
  {
    id: "America/Los_Angeles",
    offset: "-08:00",
    region: "America",
    city: "Los Angeles",
    label: "(UTC-08:00) Los Angeles — America/Los_Angeles",
  },
  {
    id: "America/Mexico_City",
    offset: "-06:00",
    region: "America",
    city: "Mexico City",
    label: "(UTC-06:00) Mexico City — America/Mexico_City",
  },
  {
    id: "America/New_York",
    offset: "-05:00",
    region: "America",
    city: "New York",
    label: "(UTC-05:00) New York — America/New_York",
  },
  {
    id: "America/Sao_Paulo",
    offset: "-03:00",
    region: "America",
    city: "São Paulo",
    label: "(UTC-03:00) São Paulo — America/Sao_Paulo",
  },
  {
    id: "America/Toronto",
    offset: "-05:00",
    region: "America",
    city: "Toronto",
    label: "(UTC-05:00) Toronto — America/Toronto",
  },
  {
    id: "America/Vancouver",
    offset: "-08:00",
    region: "America",
    city: "Vancouver",
    label: "(UTC-08:00) Vancouver — America/Vancouver",
  },
  {
    id: "Asia/Bangkok",
    offset: "+07:00",
    region: "Asia",
    city: "Bangkok",
    label: "(UTC+07:00) Bangkok — Asia/Bangkok",
  },
  {
    id: "Asia/Colombo",
    offset: "+05:30",
    region: "Asia",
    city: "Colombo",
    label: "(UTC+05:30) Colombo — Asia/Colombo",
  },
  {
    id: "Asia/Dhaka",
    offset: "+06:00",
    region: "Asia",
    city: "Dhaka",
    label: "(UTC+06:00) Dhaka — Asia/Dhaka",
  },
  {
    id: "Asia/Dubai",
    offset: "+04:00",
    region: "Asia",
    city: "Dubai",
    label: "(UTC+04:00) Dubai — Asia/Dubai",
  },
  {
    id: "Asia/Ho_Chi_Minh",
    offset: "+07:00",
    region: "Asia",
    city: "Ho Chi Minh City",
    label: "(UTC+07:00) Ho Chi Minh City — Asia/Ho_Chi_Minh",
  },
  {
    id: "Asia/Hong_Kong",
    offset: "+08:00",
    region: "Asia",
    city: "Hong Kong",
    label: "(UTC+08:00) Hong Kong — Asia/Hong_Kong",
  },
  {
    id: "Asia/Jakarta",
    offset: "+07:00",
    region: "Asia",
    city: "Jakarta",
    label: "(UTC+07:00) Jakarta — Asia/Jakarta",
  },
  {
    id: "Asia/Jayapura",
    offset: "+09:00",
    region: "Asia",
    city: "Jayapura",
    label: "(UTC+09:00) Jayapura — Asia/Jayapura",
  },
  {
    id: "Asia/Karachi",
    offset: "+05:00",
    region: "Asia",
    city: "Karachi",
    label: "(UTC+05:00) Karachi — Asia/Karachi",
  },
  {
    id: "Asia/Kolkata",
    offset: "+05:30",
    region: "Asia",
    city: "Kolkata",
    label: "(UTC+05:30) Kolkata — Asia/Kolkata",
  },
  {
    id: "Asia/Kuala_Lumpur",
    offset: "+08:00",
    region: "Asia",
    city: "Kuala Lumpur",
    label: "(UTC+08:00) Kuala Lumpur — Asia/Kuala_Lumpur",
  },
  {
    id: "Asia/Makassar",
    offset: "+08:00",
    region: "Asia",
    city: "Makassar",
    label: "(UTC+08:00) Makassar — Asia/Makassar",
  },
  {
    id: "Asia/Manila",
    offset: "+08:00",
    region: "Asia",
    city: "Manila",
    label: "(UTC+08:00) Manila — Asia/Manila",
  },
  {
    id: "Asia/Seoul",
    offset: "+09:00",
    region: "Asia",
    city: "Seoul",
    label: "(UTC+09:00) Seoul — Asia/Seoul",
  },
  {
    id: "Asia/Shanghai",
    offset: "+08:00",
    region: "Asia",
    city: "Shanghai",
    label: "(UTC+08:00) Shanghai — Asia/Shanghai",
  },
  {
    id: "Asia/Singapore",
    offset: "+08:00",
    region: "Asia",
    city: "Singapore",
    label: "(UTC+08:00) Singapore — Asia/Singapore",
  },
  {
    id: "Asia/Taipei",
    offset: "+08:00",
    region: "Asia",
    city: "Taipei",
    label: "(UTC+08:00) Taipei — Asia/Taipei",
  },
  {
    id: "Asia/Tehran",
    offset: "+03:30",
    region: "Asia",
    city: "Tehran",
    label: "(UTC+03:30) Tehran — Asia/Tehran",
  },
  {
    id: "Asia/Tokyo",
    offset: "+09:00",
    region: "Asia",
    city: "Tokyo",
    label: "(UTC+09:00) Tokyo — Asia/Tokyo",
  },
  {
    id: "Australia/Melbourne",
    offset: "+10:00",
    region: "Australia",
    city: "Melbourne",
    label: "(UTC+10:00) Melbourne — Australia/Melbourne",
  },
  {
    id: "Australia/Perth",
    offset: "+08:00",
    region: "Australia",
    city: "Perth",
    label: "(UTC+08:00) Perth — Australia/Perth",
  },
  {
    id: "Australia/Sydney",
    offset: "+10:00",
    region: "Australia",
    city: "Sydney",
    label: "(UTC+10:00) Sydney — Australia/Sydney",
  },
  {
    id: "Europe/Amsterdam",
    offset: "+01:00",
    region: "Europe",
    city: "Amsterdam",
    label: "(UTC+01:00) Amsterdam — Europe/Amsterdam",
  },
  {
    id: "Europe/Berlin",
    offset: "+01:00",
    region: "Europe",
    city: "Berlin",
    label: "(UTC+01:00) Berlin — Europe/Berlin",
  },
  {
    id: "Europe/London",
    offset: "+00:00",
    region: "Europe",
    city: "London",
    label: "(UTC+00:00) London — Europe/London",
  },
  {
    id: "Europe/Madrid",
    offset: "+01:00",
    region: "Europe",
    city: "Madrid",
    label: "(UTC+01:00) Madrid — Europe/Madrid",
  },
  {
    id: "Europe/Moscow",
    offset: "+03:00",
    region: "Europe",
    city: "Moscow",
    label: "(UTC+03:00) Moscow — Europe/Moscow",
  },
  {
    id: "Europe/Paris",
    offset: "+01:00",
    region: "Europe",
    city: "Paris",
    label: "(UTC+01:00) Paris — Europe/Paris",
  },
  {
    id: "Europe/Rome",
    offset: "+01:00",
    region: "Europe",
    city: "Rome",
    label: "(UTC+01:00) Rome — Europe/Rome",
  },
  {
    id: "Pacific/Auckland",
    offset: "+12:00",
    region: "Pacific",
    city: "Auckland",
    label: "(UTC+12:00) Auckland — Pacific/Auckland",
  },
  {
    id: "Pacific/Fiji",
    offset: "+12:00",
    region: "Pacific",
    city: "Suva",
    label: "(UTC+12:00) Suva — Pacific/Fiji",
  },
];

/** Every catalog identifier, in catalog order. */
export const TIMEZONE_IDS: readonly string[] = TIMEZONES.map((entry) => entry.id);

/**
 * Returns the catalog entries for one region, in catalog order.
 * @param region - region to select.
 * @returns the entries whose `region` matches, never `undefined`.
 */
const entriesForRegion = (region: TimezoneRegion): readonly TimezoneEntry[] =>
  TIMEZONES.filter((entry) => entry.region === region);

/** Catalog entries grouped by region, derived from {@link TIMEZONES} so the two never drift. */
export const TIMEZONES_BY_REGION: Record<TimezoneRegion, readonly TimezoneEntry[]> = {
  Africa: entriesForRegion("Africa"),
  America: entriesForRegion("America"),
  Asia: entriesForRegion("Asia"),
  Australia: entriesForRegion("Australia"),
  Europe: entriesForRegion("Europe"),
  Pacific: entriesForRegion("Pacific"),
  UTC: entriesForRegion("UTC"),
};

/**
 * Validates an IANA timezone identifier against the runtime's `Intl` data. Accepts any
 * identifier the runtime knows, not only catalog entries, so future zones need no code change.
 * @param id - candidate identifier, for example `Asia/Jakarta`.
 * @returns `true` when `Intl.DateTimeFormat` accepts the identifier.
 */
export function isValidTimezone(id: string): boolean {
  if (typeof id !== "string" || id.length === 0) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: id });
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads the numeric date-time parts of `date` as rendered in `timeZone`.
 * @param date - instant to render.
 * @param timeZone - IANA identifier to render in.
 * @returns year, month (1–12), day, hour, minute and second in that zone.
 * @throws {RangeError} when `timeZone` is not a valid IANA identifier.
 */
function zonedParts(
  date: Date,
  timeZone: string,
): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = new Map(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const value = parts.get(type);
    if (value === undefined) {
      throw new RangeError(`Intl.DateTimeFormat omitted ${type} for ${timeZone}.`);
    }
    return Number(value);
  };
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  };
}

/**
 * Computes the UTC offset of a timezone at a given instant, honouring daylight saving time.
 * @param id - IANA identifier, for example `Asia/Jakarta`.
 * @param date - instant to evaluate; defaults to now.
 * @returns the offset as `±HH:MM`, for example `+07:00` or `-05:00`.
 * @throws {RangeError} when `id` is not a valid IANA identifier.
 */
export function getTimezoneOffset(id: string, date: Date = new Date()): string {
  if (!isValidTimezone(id)) {
    throw new RangeError(`Unknown IANA timezone: ${id}`);
  }
  const zoned = zonedParts(date, id);
  const zonedAsUtcMs = Date.UTC(
    zoned.year,
    zoned.month - 1,
    zoned.day,
    zoned.hour,
    zoned.minute,
    zoned.second,
  );
  const utcSecondsMs = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
  );
  const offsetMinutes = Math.round((zonedAsUtcMs - utcSecondsMs) / 60000);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const minutes = String(absolute % 60).padStart(2, "0");
  return `${sign}${hours}:${minutes}`;
}

/**
 * Resolves the effective timezone hierarchically: the user's personal override wins, then
 * the member's override, then the institutional default, then `Asia/Jakarta`. Invalid or
 * blank candidates are skipped rather than rejected, so a stale stored value can never
 * break rendering.
 * @param userTimezone - personal `users.timezone` override, if any.
 * @param memberTimezone - personal `members.timezone` override, if any.
 * @param defaultTimezone - institutional `defaultTimezone` setting, if any.
 * @returns the first valid IANA identifier in the hierarchy, or `Asia/Jakarta`.
 */
export function resolveTimezone(
  userTimezone?: string | null,
  memberTimezone?: string | null,
  defaultTimezone?: string | null,
): string {
  for (const candidate of [userTimezone, memberTimezone, defaultTimezone]) {
    if (typeof candidate === "string" && candidate.length > 0 && isValidTimezone(candidate)) {
      return candidate;
    }
  }
  return DEFAULT_TIMEZONE;
}

/**
 * Formats an ISO 8601 instant in a timezone, with an explicit timezone label.
 * @param iso - ISO 8601 instant, for example `2026-12-01T08:30:00.000Z`.
 * @param timeZone - IANA identifier to render in; defaults to `Asia/Jakarta`.
 * @param locale - BCP 47 locale for month/day names; defaults to `id-ID`.
 * @param options - `Intl.DateTimeFormat` options merged over a medium-date / short-time /
 *   short-timezone-name default; `timeZone` always comes from the `timeZone` argument.
 * @returns the formatted date-time, for example `1 Des 2026, 15.30 WIB`.
 * @throws {RangeError} when `iso` is not a parseable date or `timeZone` is not valid.
 */
export function formatInTimezone(
  iso: string,
  timeZone: string = DEFAULT_TIMEZONE,
  locale: string = "id-ID",
  options: Intl.DateTimeFormatOptions = {},
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid ISO 8601 date: ${iso}`);
  }
  if (!isValidTimezone(timeZone)) {
    throw new RangeError(`Unknown IANA timezone: ${timeZone}`);
  }
  // `dateStyle` / `timeStyle` cannot be combined with `timeZoneName`, so the
  // default is spelled out field-by-field and any dateStyle/timeStyle the
  // caller passed is dropped rather than throwing.
  const { dateStyle: _dateStyle, timeStyle: _timeStyle, ...callerOptions } = options;
  const merged: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
    ...callerOptions,
    timeZone,
  };
  return new Intl.DateTimeFormat(locale, merged).format(date);
}

/**
 * A parsed ISO 8601 duration. All components are non-negative; `seconds` may be fractional.
 */
export interface IsoDuration {
  /** Whole weeks (7 days each). */
  weeks: number;
  /** Whole days, excluding weeks. */
  days: number;
  /** Whole hours. */
  hours: number;
  /** Whole minutes. */
  minutes: number;
  /** Seconds, optionally fractional. */
  seconds: number;
}

const DURATION_PATTERN = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

/**
 * Parses an ISO 8601 duration such as `P7D` or `PT1H30M`.
 * @param value - duration string, for example `P7D`, `PT1H30M`, `P1W2DT3H`.
 * @returns the parsed components, with absent components as `0`.
 * @throws {RangeError} when `value` is not a valid ISO 8601 duration.
 */
export function parseIsoDuration(value: string): IsoDuration {
  const match = DURATION_PATTERN.exec(value);
  if (match === null) {
    throw new RangeError(`Invalid ISO 8601 duration: ${value}`);
  }
  const weeks = match[1] === undefined ? 0 : Number(match[1]);
  const days = match[2] === undefined ? 0 : Number(match[2]);
  const hours = match[3] === undefined ? 0 : Number(match[3]);
  const minutes = match[4] === undefined ? 0 : Number(match[4]);
  const seconds = match[5] === undefined ? 0 : Number(match[5]);
  if (weeks === 0 && days === 0 && hours === 0 && minutes === 0 && seconds === 0) {
    throw new RangeError(`Invalid ISO 8601 duration: ${value}`);
  }
  return { weeks, days, hours, minutes, seconds };
}

/**
 * Formats a duration as an ISO 8601 duration string.
 * @param duration - components to format; every component must be finite and non-negative,
 *   and all but `seconds` must be whole numbers.
 * @returns the duration, for example `P7D` or `PT1H30M`; an all-zero duration is `PT0S`.
 * @throws {RangeError} when any component is negative, non-finite, or (except `seconds`) fractional.
 */
export function formatIsoDuration(duration: IsoDuration): string {
  const { weeks, days, hours, minutes, seconds } = duration;
  for (const [name, value] of [
    ["weeks", weeks],
    ["days", days],
    ["hours", hours],
    ["minutes", minutes],
  ] as const) {
    if (!Number.isInteger(value) || value < 0) {
      throw new RangeError(`Duration ${name} must be a non-negative integer, got ${value}.`);
    }
  }
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new RangeError(`Duration seconds must be a finite non-negative number, got ${seconds}.`);
  }
  if (weeks === 0 && days === 0 && hours === 0 && minutes === 0 && seconds === 0) {
    return "PT0S";
  }
  const datePart = `${weeks > 0 ? `${weeks}W` : ""}${days > 0 ? `${days}D` : ""}`;
  const timePart = `${hours > 0 ? `${hours}H` : ""}${minutes > 0 ? `${minutes}M` : ""}${
    seconds > 0 ? `${seconds}S` : ""
  }`;
  return `P${datePart}${timePart === "" ? "" : `T${timePart}`}`;
}

/**
 * Converts a parsed duration to milliseconds (a week is 7 days; months and years are not
 * representable in {@link IsoDuration} because their length varies).
 * @param duration - parsed duration.
 * @returns the total length in milliseconds.
 */
export function durationToMilliseconds(duration: IsoDuration): number {
  return (
    (((duration.weeks * 7 + duration.days) * 24 + duration.hours) * 60 + duration.minutes) * 60 * 1000 +
    duration.seconds * 1000
  );
}
