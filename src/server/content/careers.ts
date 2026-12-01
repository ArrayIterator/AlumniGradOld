/**
 * Careers storage: alumni job board, business directory and mentorship matching.
 * All reads are scoped so a caller only ever sees their own mentorships unless they
 * hold the wildcard grant (superadmin); jobs and businesses are public listings.
 */
import { join } from "node:path";
import {
  createTranslator,
  DEFAULT_LOCALE,
  interpolateVars,
  resolveLocale,
  type TranslationBundle,
  type TranslationDictionary,
  type Translator,
} from "../../shared/theme";
import { type Db, fromDbTime, likeEscape, newId, toDbTime, toNumber } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import { indexEntity, SEARCH_FIELD_WEIGHTS } from "./search-index";

/** Employment kinds stored in `jobs.employment_type`. */
export const EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "internship"] as const;
/** Employment kind. */
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
/** Job listing states. */
export const JOB_STATUSES = ["open", "closed"] as const;
/** Job listing state. */
export type JobStatus = (typeof JOB_STATUSES)[number];
/** Mentorship states. */
export const MENTORSHIP_STATUSES = ["requested", "active", "completed", "declined"] as const;
/** Mentorship state. */
export type MentorshipStatus = (typeof MENTORSHIP_STATUSES)[number];

// ---------------------------------------------------------------------------
// i18n: user-facing strings for the E3 business modules
// ---------------------------------------------------------------------------

/**
 * Translations-table domain for business-module RPC strings (migration 0002). System
 * strings live in domain `core` with an empty context, exactly like the seeded core
 * strings; the dotted source key is the stable identity, the English text is only the
 * shipped default and is never rendered when a translation exists.
 */
export const MODULE_I18N_DOMAIN = "core";

/**
 * Every user-facing source key emitted by the E3 business modules
 * (careers, campaigns, newsletter, landing, analytics, search), with its shipped
 * English default. Keys are dotted and stable: rewording the English default never
 * breaks an admin override stored under the key. This registry is the scan surface
 * for the Translations manager — these keys do not appear in `.hbs` templates, so
 * `scanThemeStrings` cannot discover them; the manager reads this list instead.
 * No Translations UI is built here (that is Worker A/D's `translation.*` surface).
 */
export const MODULE_TRANSLATION_KEYS: Record<string, string> = {
  // Careers
  "careers.job.notFound": "Job not found",
  "careers.job.invalidCursor": "Invalid params: cursor is malformed",
  "careers.job.invalidEmploymentType": "Invalid params: employmentType is unknown",
  "careers.mentorship.selfRequest": "Invalid params: mentor and mentee must differ",
  "careers.mentorship.mentorNotFound": "Mentor profile not found",
  "careers.mentorship.duplicate": "A mentorship request for this pair already exists",
  // Campaigns
  "campaigns.campaign.notFound": "Campaign not found",
  "campaigns.campaign.invalidGoal": "Invalid params: goalAmount must be a positive integer",
  "campaigns.campaign.invalidEndsAt": "Invalid params: endsAt must be an ISO date",
  "campaigns.campaign.notActive": "Campaign is not accepting donations",
  "campaigns.donation.invalidAmount": "Invalid params: amount must be a positive integer",
  // Newsletter
  "newsletter.invalidSegment": "Invalid params: segment is unknown",
  "newsletter.invalidScheduledAt": "Invalid params: scheduledAt must be an ISO date",
  "newsletter.notFound": "Newsletter not found",
  "newsletter.alreadySent": "Newsletter is already {{status}}",
  "newsletter.deliveryFailed":
    "Newsletter delivery failed: {{delivered}} of {{recipients}} recipients reached",
  "newsletter.tracking.invalidUrl": "Invalid params: url must be http(s) or root-relative",
  // Landing
  "landing.sections.notArray": "Invalid params: sections must be an array",
  "landing.sections.invalidType": "Invalid params: sections[{{index}}].type must be one of {{types}}",
  "landing.sections.invalidProps": "Invalid params: sections[{{index}}].props must be an object",
  "landing.sections.invalidProp":
    "Invalid params: sections[{{index}}].props.{{key}} must be a string, number, boolean or string array",
  // Analytics
  "analytics.invalidDate": "Invalid params: {{field}} must be YYYY-MM-DD",
  "analytics.invalidRange": "Invalid params: from must not be after to",
  // Search
  "search.emptyQuery": "Invalid params: q must not be empty",
  "search.invalidLimit": "Invalid params: limit must be between 1 and 100",
  "search.invalidCursor": "Invalid params: cursor is malformed",
  "search.invalidTypes": "Invalid params: types must be among {{types}}",
  "search.typesNotArray": "Invalid params: types must be a non-empty array",
};

/**
 * Indonesian (`id`) translations for every key in {@link MODULE_TRANSLATION_KEYS}.
 * Coverage is 1:1 by construction — the test suite fails when a key exists in one map
 * but not the other, so no English key can ship without an Indonesian counterpart.
 *
 * These pairs are the source Worker A / the integrator copies into
 * `locales/id.json` and `themes/default/locales/id.json` (both owned by Worker A and
 * deliberately not edited here). Until then, {@link loadModuleTranslator} layers this
 * map into the core-bundle layer for locale `id`, so `id` rendering already uses these
 * strings; a file bundle entry still wins over this map when Worker A adds the key
 * there, and a DB override wins over both.
 */
export const MODULE_TRANSLATION_KEYS_ID: Record<string, string> = {
  // Careers
  "careers.job.notFound": "Lowongan tidak ditemukan",
  "careers.job.invalidCursor": "Parameter tidak valid: cursor tidak valid",
  "careers.job.invalidEmploymentType": "Parameter tidak valid: employmentType tidak dikenal",
  "careers.mentorship.selfRequest": "Parameter tidak valid: mentor dan mentee harus berbeda",
  "careers.mentorship.mentorNotFound": "Profil mentor tidak ditemukan",
  "careers.mentorship.duplicate": "Permintaan mentorship untuk pasangan ini sudah ada",
  // Campaigns
  "campaigns.campaign.notFound": "Kampanye tidak ditemukan",
  "campaigns.campaign.invalidGoal": "Parameter tidak valid: goalAmount harus bilangan bulat positif",
  "campaigns.campaign.invalidEndsAt": "Parameter tidak valid: endsAt harus tanggal ISO",
  "campaigns.campaign.notActive": "Kampanye tidak sedang menerima donasi",
  "campaigns.donation.invalidAmount": "Parameter tidak valid: amount harus bilangan bulat positif",
  // Newsletter
  "newsletter.invalidSegment": "Parameter tidak valid: segment tidak dikenal",
  "newsletter.invalidScheduledAt": "Parameter tidak valid: scheduledAt harus tanggal ISO",
  "newsletter.notFound": "Newsletter tidak ditemukan",
  "newsletter.alreadySent": "Newsletter sudah {{status}}",
  "newsletter.deliveryFailed":
    "Pengiriman newsletter gagal: {{delivered}} dari {{recipients}} penerima tercapai",
  "newsletter.tracking.invalidUrl": "Parameter tidak valid: url harus http(s) atau diawali /",
  // Landing
  "landing.sections.notArray": "Parameter tidak valid: sections harus berupa array",
  "landing.sections.invalidType":
    "Parameter tidak valid: sections[{{index}}].type harus salah satu dari {{types}}",
  "landing.sections.invalidProps": "Parameter tidak valid: sections[{{index}}].props harus berupa object",
  "landing.sections.invalidProp":
    "Parameter tidak valid: sections[{{index}}].props.{{key}} harus berupa string, number, boolean, atau array string",
  // Analytics
  "analytics.invalidDate": "Parameter tidak valid: {{field}} harus berformat YYYY-MM-DD",
  "analytics.invalidRange": "Parameter tidak valid: from tidak boleh setelah to",
  // Search
  "search.emptyQuery": "Parameter tidak valid: q tidak boleh kosong",
  "search.invalidLimit": "Parameter tidak valid: limit harus antara 1 dan 100",
  "search.invalidCursor": "Parameter tidak valid: cursor tidak valid",
  "search.invalidTypes": "Parameter tidak valid: types harus salah satu dari {{types}}",
  "search.typesNotArray": "Parameter tidak valid: types harus berupa array yang tidak kosong",
};

/** Loads one JSON locale bundle, or `undefined` when the file is absent or unparseable. */
async function loadBundleFile(path: string): Promise<TranslationBundle | undefined> {
  try {
    const file = Bun.file(path);
    if (!(await file.exists())) {
      return undefined;
    }
    const parsed: unknown = await file.json();
    if (typeof parsed !== "object" || parsed === null) {
      return undefined;
    }
    return parsed as TranslationBundle;
  } catch {
    return undefined;
  }
}

/**
 * Loads a translator for business-module RPC messages, reusing the shared layered
 * translator (`src/shared/theme.ts`) so this module can never drift from the
 * system-wide resolution order:
 * DB admin overrides (`translations`, domain `core` — including `en`: English is not
 * special and can be overridden exactly like any locale) → active theme bundle
 * (`themes/<slug>/locales/<locale>.json`) → core bundle (`locales/<locale>.json`,
 * merged over the module's own shipped `en`/`id` maps from
 * {@link MODULE_TRANSLATION_KEYS} / {@link MODULE_TRANSLATION_KEYS_ID}) →
 * `defaultLocale` bundle → the shipped English default from
 * {@link MODULE_TRANSLATION_KEYS}.
 *
 * The active theme slug is read from the `settings` table, so a theme switch applies
 * without a restart. Missing tables or bundle files degrade gracefully to the next
 * layer instead of failing the request.
 * @param locale - effective locale (site `defaultLocale`); defaults to `id`.
 * @returns a translator bound to those layers.
 */
export async function loadModuleTranslator(db: Db, locale?: string): Promise<Translator> {
  const effectiveLocale = resolveLocale(locale);
  const fallbackLocale = DEFAULT_LOCALE;
  let dbOverrides: TranslationDictionary | undefined;
  try {
    const locales =
      effectiveLocale === fallbackLocale ? [effectiveLocale] : [effectiveLocale, fallbackLocale];
    const rows = await db.sql`SELECT locale, source_key, value FROM translations
      WHERE domain = ${MODULE_I18N_DOMAIN} AND context = '' AND locale IN ${db.sql(locales)}`;
    dbOverrides = {};
    for (const row of rows as Record<string, unknown>[]) {
      const localeKey = String(row.locale);
      let bucket = dbOverrides[localeKey];
      if (!bucket) {
        bucket = {};
        dbOverrides[localeKey] = bucket;
      }
      bucket[String(row.source_key)] = String(row.value);
    }
  } catch {
    dbOverrides = undefined;
  }
  let themeSlug = "default";
  try {
    const rows = await db.sql`SELECT setting_value FROM settings WHERE setting_key = 'active_theme'`;
    const parsed: unknown = JSON.parse(String(rows[0]?.setting_value ?? '"default"'));
    if (typeof parsed === "string" && parsed.length > 0) {
      themeSlug = parsed;
    }
  } catch {
    // Keep the default theme slug.
  }
  const root = join(import.meta.dir, "..", "..", "..");
  const themeBundle: TranslationDictionary = {};
  const coreBundle: TranslationDictionary = {};
  // The module's own shipped translations are its core-bundle contribution for these
  // keys: file bundles (added by Worker A) win over them via spread order, and the DB
  // and theme layers above still win over the whole core bundle.
  coreBundle[fallbackLocale] = { ...MODULE_TRANSLATION_KEYS_ID };
  coreBundle.en = { ...MODULE_TRANSLATION_KEYS };
  for (const loc of [effectiveLocale, fallbackLocale]) {
    const theme = await loadBundleFile(join(root, "themes", themeSlug, "locales", `${loc}.json`));
    if (theme) {
      themeBundle[loc] = theme;
    }
    const core = await loadBundleFile(join(root, "locales", `${loc}.json`));
    if (core) {
      coreBundle[loc] = { ...coreBundle[loc], ...core };
    }
  }
  return createTranslator({
    locale: effectiveLocale,
    defaultLocale: fallbackLocale,
    themeBundle,
    coreBundle,
    ...(dbOverrides ? { dbOverrides } : {}),
  });
}

/**
 * Translates one module source key for an RPC error or message.
 * @param key - dotted key from {@link MODULE_TRANSLATION_KEYS}.
 * @param locale - effective locale (site `defaultLocale`); defaults to `id`.
 * @param vars - values for `{{name}}` placeholders in the string.
 * @returns the translated string, or the shipped English default when no layer
 * translates the key. A DB override for `en` wins over every bundle and the default.
 */
export async function translateModuleMessage(
  db: Db,
  key: string,
  locale?: string,
  vars?: Record<string, string | number>,
): Promise<string> {
  const translator = await loadModuleTranslator(db, locale);
  const hit = translator.translate(key, vars);
  if (hit !== key) {
    return hit;
  }
  return interpolateVars(MODULE_TRANSLATION_KEYS[key] ?? key, vars);
}

/** A job listing. */
export interface Job {
  id: string;
  title: string;
  company: string;
  location: string | null;
  employmentType: EmploymentType;
  referrerId: string | null;
  status: JobStatus;
  postedAt: string | null;
}

/** A business directory entry. */
export interface Business {
  id: string;
  ownerId: string;
  name: string;
  category: string | null;
  city: string | null;
}

/** A mentorship pairing request. */
export interface Mentorship {
  id: string;
  mentorId: string;
  menteeId: string;
  status: MentorshipStatus;
  createdAt: string | null;
}

/** Opaque keyset cursor: the `(posted_at, id)` of the last row on the previous page. */
export interface PageCursor {
  t: string;
  id: string;
}

/**
 * Encodes a keyset cursor as URL-safe base64.
 * @param t - `posted_at` (ISO 8601) of the last row.
 * @param id - id of the last row.
 */
export function encodePageCursor(t: string, id: string): string {
  return Buffer.from(JSON.stringify({ t, id }), "utf8").toString("base64url");
}

/**
 * Decodes a keyset cursor.
 * @param db - database handle, used only to resolve the translated error message.
 * @param locale - effective locale for the error message.
 * @throws `invalidParams` when the cursor is not a well-formed `{t, id}` payload.
 */
export async function decodePageCursor(
  db: Db,
  cursor: string | null | undefined,
  locale?: string,
): Promise<PageCursor | null> {
  if (cursor === null || cursor === undefined || cursor === "") {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as Record<string, unknown>).t !== "string" ||
      typeof (parsed as Record<string, unknown>).id !== "string" ||
      Number.isNaN(Date.parse((parsed as Record<string, unknown>).t as string))
    ) {
      throw new Error("bad cursor");
    }
    return parsed as PageCursor;
  } catch {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "careers.job.invalidCursor", locale),
      { field: "cursor" },
    );
  }
}

/** Filters for {@link listJobs}. */
export interface JobFilter {
  location?: string | undefined;
  employmentType?: EmploymentType | undefined;
  status?: JobStatus | undefined;
  limit: number;
  cursor?: string | null | undefined;
  /** Effective locale for error messages. */
  locale?: string | undefined;
}

function toJob(r: Record<string, unknown>): Job {
  return {
    id: String(r.id),
    title: String(r.title),
    company: String(r.company),
    location: (r.location as string | null) ?? null,
    employmentType: r.employment_type as EmploymentType,
    referrerId: (r.referrer_id as string | null) ?? null,
    status: r.status as JobStatus,
    postedAt: fromDbTime(r.posted_at),
  };
}

function toBusiness(r: Record<string, unknown>): Business {
  return {
    id: String(r.id),
    ownerId: String(r.owner_id),
    name: String(r.name),
    category: (r.category as string | null) ?? null,
    city: (r.city as string | null) ?? null,
  };
}

function toMentorship(r: Record<string, unknown>): Mentorship {
  return {
    id: String(r.id),
    mentorId: String(r.mentor_id),
    menteeId: String(r.mentee_id),
    status: r.status as MentorshipStatus,
    createdAt: fromDbTime(r.created_at),
  };
}

/**
 * Lists open jobs newest first, keyset-paginated on `(posted_at, id)`.
 * @returns the page plus an opaque `nextCursor` (`null` when the page is exhausted).
 */
export async function listJobs(db: Db, f: JobFilter) {
  const after = await decodePageCursor(db, f.cursor, f.locale);
  const where = db.sql`WHERE 1 = 1
    ${f.location ? db.sql`AND LOWER(location) LIKE ${`%${likeEscape(f.location.toLowerCase())}%`} ESCAPE '!'` : db.sql``}
    ${f.employmentType ? db.sql`AND employment_type = ${f.employmentType}` : db.sql``}
    ${f.status ? db.sql`AND status = ${f.status}` : db.sql`AND status = 'open'`}
    ${after ? db.sql`AND (posted_at < ${toDbTime(new Date(after.t))} OR (posted_at = ${toDbTime(new Date(after.t))} AND id < ${after.id}))` : db.sql``}`;
  const rows = await db.sql`SELECT * FROM jobs ${where}
    ORDER BY posted_at DESC, id DESC LIMIT ${f.limit + 1}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM jobs ${where}`;
  const page = (rows as Record<string, unknown>[]).slice(0, f.limit);
  const last = page[page.length - 1];
  const lastPostedAt = last ? fromDbTime(last.posted_at) : null;
  return {
    items: page.map(toJob),
    total: toNumber(count?.n),
    nextCursor:
      rows.length > f.limit && last !== undefined && lastPostedAt !== null
        ? encodePageCursor(lastPostedAt, String(last.id))
        : null,
  };
}

/** Loads one job by id, or `null` when it does not exist. */
export async function getJob(db: Db, id: string): Promise<Job | null> {
  const rows = await db.sql`SELECT * FROM jobs WHERE id = ${id}`;
  return rows[0] ? toJob(rows[0]) : null;
}

/** Fields accepted when creating a job. */
export interface JobInput {
  title: string;
  company: string;
  location: string | null;
  employmentType: EmploymentType;
}

/**
 * Inserts a job listing attributed to the referrer.
 * @param referrerId - the posting user; stored as `jobs.referrer_id`.
 * @param locale - effective locale for error messages.
 * @returns the stored job.
 * @throws `invalidParams` when the employment type is not one of {@link EMPLOYMENT_TYPES}.
 */
export async function createJob(db: Db, input: JobInput, referrerId: string, locale?: string): Promise<Job> {
  if (!EMPLOYMENT_TYPES.includes(input.employmentType)) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "careers.job.invalidEmploymentType", locale),
      { field: "employmentType" },
    );
  }
  const id = newId();
  const now = toDbTime(new Date());
  await db.sql`INSERT INTO jobs (id, title, company, location, employment_type, referrer_id, status, posted_at)
    VALUES (${id}, ${input.title}, ${input.company}, ${input.location}, ${input.employmentType},
            ${referrerId}, 'open', ${now})`;
  const saved = await getJob(db, id);
  if (!saved) {
    throw new Error("Job vanished after insert");
  }
  // Keep the portable FTS index in step with the stored listing.
  await indexEntity(db, "job", id, [
    { text: saved.title, weight: SEARCH_FIELD_WEIGHTS.title },
    { text: saved.company, weight: SEARCH_FIELD_WEIGHTS.excerpt },
  ]);
  return saved;
}

/** Filters for {@link listBusinesses}. */
export interface BusinessFilter {
  category?: string | undefined;
  city?: string | undefined;
  limit: number;
  offset: number;
}

/** Lists business directory entries, newest first. */
export async function listBusinesses(db: Db, f: BusinessFilter) {
  const where = db.sql`WHERE 1 = 1
    ${f.category ? db.sql`AND LOWER(category) LIKE ${`%${likeEscape(f.category.toLowerCase())}%`} ESCAPE '!'` : db.sql``}
    ${f.city ? db.sql`AND LOWER(city) LIKE ${`%${likeEscape(f.city.toLowerCase())}%`} ESCAPE '!'` : db.sql``}`;
  const rows = await db.sql`SELECT * FROM businesses ${where}
    ORDER BY name ASC, id ASC LIMIT ${f.limit} OFFSET ${f.offset}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM businesses ${where}`;
  return { items: (rows as Record<string, unknown>[]).map(toBusiness), total: toNumber(count?.n) };
}

/**
 * Creates a mentorship request from a mentee to a mentor.
 * @param mentorId - the mentor; must have a `mentor_profiles` row and must differ from `menteeId`.
 * @param menteeId - the requesting user.
 * @returns the stored request.
 * @throws `invalidParams` when mentor and mentee are the same person, `notFound` when the
 * mentor has no mentor profile, `conflict` when a request between the pair already exists.
 * @security The `mentor_id <> mentee_id` rule is also enforced by a database CHECK constraint.
 */
export async function requestMentorship(
  db: Db,
  mentorId: string,
  menteeId: string,
  locale?: string,
): Promise<Mentorship> {
  if (mentorId === menteeId) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "careers.mentorship.selfRequest", locale),
      { field: "mentorId" },
    );
  }
  const profile = await db.sql`SELECT user_id FROM mentor_profiles WHERE user_id = ${mentorId}`;
  if (!profile.length) {
    throw new RpcError(
      RPC_ERRORS.notFound,
      await translateModuleMessage(db, "careers.mentorship.mentorNotFound", locale),
    );
  }
  const existing =
    await db.sql`SELECT id FROM mentorships WHERE mentor_id = ${mentorId} AND mentee_id = ${menteeId}`;
  if (existing.length) {
    throw new RpcError(
      RPC_ERRORS.conflict,
      await translateModuleMessage(db, "careers.mentorship.duplicate", locale),
    );
  }
  const id = newId();
  const now = toDbTime(new Date());
  await db.sql`INSERT INTO mentorships (id, mentor_id, mentee_id, status, created_at)
    VALUES (${id}, ${mentorId}, ${menteeId}, 'requested', ${now})`;
  const rows = await db.sql`SELECT * FROM mentorships WHERE id = ${id}`;
  if (!rows[0]) {
    throw new Error("Mentorship vanished after insert");
  }
  return toMentorship(rows[0]);
}

/**
 * Lists mentorships visible to a caller: their own pairings only, unless `seeAll` is set
 * (superadmin wildcard), in which case every pairing is returned.
 */
export async function listMentorships(
  db: Db,
  viewerId: string,
  seeAll: boolean,
  limit: number,
  offset: number,
) {
  const where = seeAll
    ? db.sql`WHERE 1 = 1`
    : db.sql`WHERE mentor_id = ${viewerId} OR mentee_id = ${viewerId}`;
  const rows = await db.sql`SELECT * FROM mentorships ${where}
    ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM mentorships ${where}`;
  return { items: (rows as Record<string, unknown>[]).map(toMentorship), total: toNumber(count?.n) };
}
