/**
 * Forum storage: categories, threads and posts.
 *
 * Also exports the keyset-pagination cursor codec shared by the forum, agenda and
 * events modules: a cursor is the base64url encoding of the last row's
 * `{ t, id }` pair (ISO 8601 instant + row id), so paging never uses `OFFSET`.
 * Security invariants: bodies are sanitized on save (no raw HTML is ever stored),
 * locked threads reject new posts, and every read is scoped to an existing
 * category/thread — ids are never trusted blindly.
 */
import { join } from "node:path";
import type { Settings } from "../../shared/settings";
import {
  createTranslator,
  type TranslationBundle,
  type TranslationDictionary,
  type TranslationEntry,
  type Translator,
} from "../../shared/theme";
import { type Db, fromDbTime, newId, toDbTime, toNumber } from "../db";
import { loadLocaleBundle } from "../http/theme-loader";
import { RPC_ERRORS, type RpcContext, RpcError } from "../rpc/core";
import { sanitizeHtml } from "./sanitize";

/** One decoded page cursor: the sort instant and id of the last row seen. */
export interface PageCursor {
  /** ISO 8601 UTC instant of the last row on the previous page. */
  t: string;
  /** Primary key of the last row on the previous page. */
  id: string;
}

/**
 * Encodes a page cursor as base64url JSON.
 * @param t - ISO 8601 UTC instant of the last row.
 * @param id - primary key of the last row.
 * @returns the opaque cursor string.
 */
export function encodePageCursor(t: string, id: string): string {
  return Buffer.from(JSON.stringify({ t, id }), "utf8").toString("base64url");
}

/**
 * Decodes a page cursor.
 * @param cursor - opaque cursor from {@link encodePageCursor}, or `null` for the first page.
 * @param t - optional translator for the malformed-cursor message; without it the
 *   English source key is used.
 * @returns the decoded cursor, or `null` for the first page.
 * @throws {RpcError} `invalidParams` when the cursor is malformed or forged.
 */
export function decodePageCursor(cursor: string | null, t?: Translator): PageCursor | null {
  if (cursor === null) {
    return null;
  }
  const malformed = () =>
    new RpcError(
      RPC_ERRORS.invalidParams,
      t?.translate(CURSOR_STRINGS.malformed) ?? CURSOR_STRINGS.malformed,
      { field: "cursor" },
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw malformed();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw malformed();
  }
  const { t: at, id } = parsed as Record<string, unknown>;
  if (typeof at !== "string" || typeof id !== "string" || id.length === 0 || Number.isNaN(Date.parse(at))) {
    throw malformed();
  }
  return { t: at, id };
}

/** A forum category. */
export interface ForumCategory {
  id: string;
  name: string;
  position: number;
  threadCount: number;
}

/** A forum thread. */
export interface ForumThread {
  id: string;
  categoryId: string;
  categoryName: string;
  title: string;
  authorId: string | null;
  author: string;
  isPinned: boolean;
  isLocked: boolean;
  lastActivityAt: string | null;
  postCount: number;
}

/** A single post inside a thread. */
export interface ForumPost {
  id: string;
  threadId: string;
  authorId: string | null;
  author: string;
  body: string;
  createdAt: string | null;
}

const THREAD_SELECT = (db: Db) => db.sql`
  SELECT t.*, c.name AS category_name, u.display_name AS author_name,
    (SELECT COUNT(*) FROM forum_posts p WHERE p.thread_id = t.id) AS post_count
  FROM forum_threads t JOIN forum_categories c ON c.id = t.category_id
  LEFT JOIN users u ON u.id = t.author_id`;

function toThread(r: Record<string, unknown>): ForumThread {
  return {
    id: String(r.id),
    categoryId: String(r.category_id),
    categoryName: String(r.category_name),
    title: String(r.title),
    authorId: (r.author_id as string | null) ?? null,
    author: (r.author_name as string | null) ?? "",
    isPinned: Number(r.is_pinned) === 1,
    isLocked: Number(r.is_locked) === 1,
    lastActivityAt: fromDbTime(r.last_activity_at),
    postCount: toNumber(r.post_count),
  };
}

function toPost(r: Record<string, unknown>): ForumPost {
  return {
    id: String(r.id),
    threadId: String(r.thread_id),
    authorId: (r.author_id as string | null) ?? null,
    author: (r.author_name as string | null) ?? "",
    body: String(r.body),
    createdAt: fromDbTime(r.created_at),
  };
}

/**
 * Lists every category with its thread count, in display order.
 * @param db - database handle.
 * @returns categories ordered by `position`, then name.
 */
export async function listCategories(db: Db): Promise<ForumCategory[]> {
  const rows = await db.sql`
    SELECT c.*, (SELECT COUNT(*) FROM forum_threads t WHERE t.category_id = c.id) AS thread_count
    FROM forum_categories c ORDER BY c.position ASC, c.name ASC`;
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    name: String(r.name),
    position: toNumber(r.position),
    threadCount: toNumber(r.thread_count),
  }));
}

/** Filters for {@link listThreads}. */
export interface ThreadFilter {
  categoryId?: string | undefined;
  limit: number;
  cursor?: string | null | undefined;
}

/**
 * Lists threads newest-activity first with keyset pagination.
 * @param db - database handle.
 * @param f - optional category filter, page size and cursor.
 * @param t - optional translator for user-facing messages.
 * @returns the page of threads and the cursor for the next page (`null` at the end).
 */
export async function listThreads(
  db: Db,
  f: ThreadFilter,
  t?: Translator,
): Promise<{ items: ForumThread[]; nextCursor: string | null }> {
  const cursor = decodePageCursor(f.cursor ?? null, t);
  const where = db.sql`WHERE 1 = 1
    ${f.categoryId ? db.sql`AND t.category_id = ${f.categoryId}` : db.sql``}
    ${
      cursor
        ? db.sql`AND (t.last_activity_at < ${toDbTime(new Date(cursor.t))}
          OR (t.last_activity_at = ${toDbTime(new Date(cursor.t))} AND t.id < ${cursor.id}))`
        : db.sql``
    }`;
  const rows = await db.sql`${THREAD_SELECT(db)} ${where}
    ORDER BY t.last_activity_at DESC, t.id DESC LIMIT ${f.limit + 1}`;
  const items = (rows as Record<string, unknown>[]).map(toThread);
  const hasMore = items.length > f.limit;
  const page = hasMore ? items.slice(0, f.limit) : items;
  const last = page[page.length - 1];
  return {
    items: page,
    nextCursor: hasMore && last?.lastActivityAt ? encodePageCursor(last.lastActivityAt, last.id) : null,
  };
}

/** Input for {@link createThread}. */
export interface ThreadInput {
  categoryId: string;
  title: string;
  body: string;
}

/**
 * Creates a thread together with its opening post, atomically.
 * @param db - database handle.
 * @param input - category, title and opening-post body (sanitized on save).
 * @param authorId - id of the posting user.
 * @param t - optional translator for user-facing messages.
 * @returns the created thread with its first post.
 * @throws {RpcError} `notFound` when the category does not exist.
 */
export async function createThread(
  db: Db,
  input: ThreadInput,
  authorId: string,
  t?: Translator,
): Promise<{ thread: ForumThread; post: ForumPost }> {
  const [category] = await db.sql`SELECT id FROM forum_categories WHERE id = ${input.categoryId}`;
  if (!category) {
    throw new RpcError(
      RPC_ERRORS.notFound,
      t?.translate(FORUM_STRINGS.categoryNotFound) ?? FORUM_STRINGS.categoryNotFound,
    );
  }
  const body = await sanitizeHtml(input.body);
  const threadId = newId();
  const postId = newId();
  const now = toDbTime(new Date());
  await db.sql.begin(async (tx) => {
    await tx`INSERT INTO forum_threads (id, category_id, author_id, title, is_pinned, is_locked, last_activity_at)
      VALUES (${threadId}, ${input.categoryId}, ${authorId}, ${input.title}, 0, 0, ${now})`;
    await tx`INSERT INTO forum_posts (id, thread_id, author_id, body, created_at)
      VALUES (${postId}, ${threadId}, ${authorId}, ${body}, ${now})`;
  });
  const thread = await getThread(db, threadId);
  if (!thread) {
    throw new Error("Thread vanished after create");
  }
  const post = thread.posts.find((p) => p.id === postId);
  if (!post) {
    throw new Error("Opening post vanished after create");
  }
  return { thread: { ...thread.thread, postCount: 1 }, post };
}

/**
 * Appends a post to a thread and bumps its last-activity time.
 * @param db - database handle.
 * @param threadId - thread to reply to.
 * @param body - post body (sanitized on save).
 * @param authorId - id of the posting user.
 * @param t - optional translator for user-facing messages.
 * @returns the created post.
 * @throws {RpcError} `notFound` when the thread does not exist, `forbidden` when it is locked.
 */
export async function createPost(
  db: Db,
  threadId: string,
  body: string,
  authorId: string,
  t?: Translator,
): Promise<ForumPost> {
  const [thread] = await db.sql`SELECT id, is_locked FROM forum_threads WHERE id = ${threadId}`;
  if (!thread) {
    throw new RpcError(
      RPC_ERRORS.notFound,
      t?.translate(FORUM_STRINGS.threadNotFound) ?? FORUM_STRINGS.threadNotFound,
    );
  }
  if (Number(thread.is_locked) === 1) {
    throw new RpcError(
      RPC_ERRORS.forbidden,
      t?.translate(FORUM_STRINGS.threadLocked) ?? FORUM_STRINGS.threadLocked,
    );
  }
  const clean = await sanitizeHtml(body);
  const postId = newId();
  const now = toDbTime(new Date());
  await db.sql.begin(async (tx) => {
    await tx`INSERT INTO forum_posts (id, thread_id, author_id, body, created_at)
      VALUES (${postId}, ${threadId}, ${authorId}, ${clean}, ${now})`;
    await tx`UPDATE forum_threads SET last_activity_at = ${now} WHERE id = ${threadId}`;
  });
  const rows = await db.sql`
    SELECT p.*, u.display_name AS author_name FROM forum_posts p
    LEFT JOIN users u ON u.id = p.author_id WHERE p.id = ${postId}`;
  const post = rows[0] ? toPost(rows[0] as Record<string, unknown>) : null;
  if (!post) {
    throw new Error("Post vanished after create");
  }
  return post;
}

/**
 * Loads one thread with its posts in chronological order (keyset-paginated).
 * @param db - database handle.
 * @param id - thread id.
 * @param page - page size and optional post cursor; defaults to the first 50 posts.
 * @param t - optional translator for user-facing messages.
 * @returns the thread and its posts page, or `null` when the thread does not exist.
 */
export async function getThread(
  db: Db,
  id: string,
  page: { limit?: number | undefined; cursor?: string | null | undefined } = {},
  t?: Translator,
): Promise<{ thread: ForumThread; posts: ForumPost[]; nextCursor: string | null } | null> {
  const rows = await db.sql`${THREAD_SELECT(db)} WHERE t.id = ${id}`;
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    return null;
  }
  const limit = page.limit ?? 50;
  const cursor = decodePageCursor(page.cursor ?? null, t);
  const where = cursor
    ? db.sql`AND (p.created_at > ${toDbTime(new Date(cursor.t))}
        OR (p.created_at = ${toDbTime(new Date(cursor.t))} AND p.id > ${cursor.id}))`
    : db.sql``;
  const postRows = await db.sql`
    SELECT p.*, u.display_name AS author_name FROM forum_posts p
    LEFT JOIN users u ON u.id = p.author_id
    WHERE p.thread_id = ${id} ${where} ORDER BY p.created_at ASC, p.id ASC LIMIT ${limit + 1}`;
  const posts = (postRows as Record<string, unknown>[]).map(toPost);
  const hasMore = posts.length > limit;
  const pagePosts = hasMore ? posts.slice(0, limit) : posts;
  const last = pagePosts[pagePosts.length - 1];
  return {
    thread: toThread(row),
    posts: pagePosts,
    nextCursor: hasMore && last?.createdAt ? encodePageCursor(last.createdAt, last.id) : null,
  };
}

/**
 * Locks or unlocks a thread. Locked threads reject new posts.
 * @param db - database handle.
 * @param id - thread id.
 * @param locked - new locked state.
 * @returns `true` when the thread exists and was updated.
 */
export async function setThreadLocked(db: Db, id: string, locked: boolean): Promise<boolean> {
  const result = await db.sql`UPDATE forum_threads SET is_locked = ${locked ? 1 : 0} WHERE id = ${id}`;
  return result.count > 0;
}

// ---------------------------------------------------------------------------
// i18n: module string tables + layered translator (SKILL.md §3)
// ---------------------------------------------------------------------------

/**
 * Forum user-facing strings. Keys are the English source keys used with
 * `{{__ "<source key>"}}` in templates; values are the same English strings.
 * Indonesian counterparts live in {@link FORUM_STRINGS_ID}. These tables are the
 * interim source for the `id`/`en` values until Worker A seeds them into
 * `locales/<locale>.json` and `themes/<slug>/locales/<locale>.json` — the file
 * bundles always win over these fallbacks (see {@link buildModuleTranslator}).
 */
export const FORUM_STRINGS = {
  categoryNotFound: "Forum category not found",
  threadNotFound: "Thread not found",
  threadLocked: "Thread is locked",
} as const;

/** Indonesian translations of {@link FORUM_STRINGS}, keyed by the English source key. */
export const FORUM_STRINGS_ID: Record<string, string> = {
  "Forum category not found": "Kategori forum tidak ditemukan",
  "Thread not found": "Utasan tidak ditemukan",
  "Thread is locked": "Utasan ini telah dikunci",
};

/** Shared keyset-pagination strings (used by forum, agenda and events). */
export const CURSOR_STRINGS = {
  malformed: "Invalid params: cursor is malformed",
} as const;

/** Indonesian translations of {@link CURSOR_STRINGS}, keyed by the English source key. */
export const CURSOR_STRINGS_ID: Record<string, string> = {
  "Invalid params: cursor is malformed": "Parameter tidak valid: cursor tidak sesuai format",
};

/**
 * Builds an identity fallback dictionary (`source key → source key`) from a
 * string table, so an `en` lookup never falls through to the `id` layer when
 * the `en` bundle has no entry for the key.
 * @param table - string table whose values are the English source keys.
 * @returns the identity dictionary.
 */
export function identityFallback(table: Record<string, string>): TranslationBundle {
  return Object.fromEntries(Object.values(table).map((key) => [key, key]));
}

/**
 * Resolves the effective locale for one RPC call: an explicit `locale` param
 * (when enabled), then the caller's stored `preferred_locale`, then the site
 * default. A missing `preferred_locale` column (pre-migration 0002 database)
 * falls back silently to the site default instead of failing the call.
 * @param db - database handle.
 * @param site - effective site settings.
 * @param session - calling session, or `null` for public calls.
 * @param requested - explicit locale from the call params, or `null`.
 * @returns an enabled ISO 639-1 locale.
 */
export async function resolveCallLocale(
  db: Db,
  site: Settings,
  session: { scope: "users" | "members"; ownerId: string } | null,
  requested: string | null,
): Promise<string> {
  if (requested !== null && /^[a-z]{2}$/.test(requested) && site.enabledLocales.includes(requested)) {
    return requested;
  }
  if (session) {
    try {
      const rows = (
        session.scope === "users"
          ? await db.sql`SELECT preferred_locale FROM users WHERE id = ${session.ownerId}`
          : await db.sql`SELECT preferred_locale FROM members WHERE id = ${session.ownerId}`
      ) as Record<string, unknown>[];
      const preferred = rows[0]?.preferred_locale;
      if (typeof preferred === "string" && site.enabledLocales.includes(preferred)) {
        return preferred;
      }
    } catch {
      // No `preferred_locale` column yet (migration 0002 not applied): fall through.
    }
  }
  return site.defaultLocale;
}

/** Options for {@link buildModuleTranslator}. */
export interface ModuleTranslatorOptions {
  /** Effective locale (ISO 639-1). */
  locale: string;
  /** Fallback locale tried before the raw source key. */
  defaultLocale: string;
  /** Server themes directory (`config.themesDir`). */
  themesDir: string;
  /** Active theme slug (`site.activeTheme`). */
  activeTheme: string;
  /** Translation domain for DB overrides (one module key: `forum`, `agenda`, `events`). */
  domain: string;
  /**
   * Module-owned fallback dictionaries, keyed by locale — lowest priority,
   * consulted only when the DB override, theme bundle and core bundle all miss,
   * and overlaid *under* the file bundles so a seeded bundle entry always wins.
   */
  fallbacks?: Record<string, TranslationBundle> | undefined;
}

/**
 * Builds a translator for one module following the SKILL §3 layer order:
 * DB overrides (`translations`, any locale including `en`) → active theme bundle
 * → core bundle → module fallback dictionaries → `defaultLocale` layers → the
 * raw English source key. An `en` DB override therefore beats every bundle,
 * and an `id` request renders the Indonesian string instead of falling back
 * to English.
 * @param db - database handle.
 * @param opts - locale, theme paths, domain and fallback dictionaries.
 * @returns a translator bound to the resolved layers.
 */
export async function buildModuleTranslator(db: Db, opts: ModuleTranslatorOptions): Promise<Translator> {
  const rows = await db.sql`SELECT locale, context, source_key, value FROM translations
    WHERE domain = ${opts.domain}`;
  const dbOverrides: TranslationEntry[] = (rows as Record<string, unknown>[]).map((r) => ({
    sourceKey: String(r.source_key),
    translation: String(r.value),
    locale: String(r.locale),
    context: String(r.context),
    domain: "db",
  }));
  const locales = [...new Set([opts.locale, opts.defaultLocale])];
  const core: TranslationDictionary = {};
  const theme: TranslationDictionary = {};
  for (const loc of locales) {
    const fileCore = await loadLocaleBundle(join(opts.themesDir, "..", "locales"), loc);
    core[loc] = { ...(opts.fallbacks?.[loc] ?? {}), ...fileCore };
    theme[loc] = await loadLocaleBundle(join(opts.themesDir, opts.activeTheme, "locales"), loc);
  }
  return createTranslator({
    locale: opts.locale,
    defaultLocale: opts.defaultLocale,
    coreBundle: core,
    themeBundle: theme,
    dbOverrides,
  });
}

/**
 * Builds the translator for one RPC call of one module: locale resolution
 * (`locale` param → caller `preferred_locale` → site default) plus the layered
 * dictionaries for that module's domain.
 * @param ctx - call context (database, config, settings, session).
 * @param params - RPC params (an optional `locale` string is honoured).
 * @param domain - translation domain (the module key).
 * @param fallbacks - module-owned fallback dictionaries, keyed by locale.
 * @returns the translator for this call.
 */
export async function moduleTranslator(
  ctx: RpcContext,
  params: Record<string, unknown>,
  domain: string,
  fallbacks?: Record<string, TranslationBundle>,
): Promise<Translator> {
  const requested = typeof params.locale === "string" ? params.locale : null;
  const locale = await resolveCallLocale(ctx.db, ctx.site, ctx.session, requested);
  return buildModuleTranslator(ctx.db, {
    locale,
    defaultLocale: ctx.site.defaultLocale,
    themesDir: ctx.config.themesDir,
    activeTheme: ctx.site.activeTheme,
    domain,
    fallbacks,
  });
}

/** Input for {@link resetTranslation}. */
export interface ResetTranslationInput {
  /** ISO 639-1 locale of the override to remove. */
  locale: string;
  /** Translation domain (the module key). */
  domain: string;
  /** Gettext context (defaults to `""`). */
  context?: string | undefined;
  /** English source key of the override to remove. */
  sourceKey: string;
}

/**
 * Resets one translation override to its default, per the migration 0002
 * contract: `UPDATE translations SET value = default_value, is_override = 0`.
 * The row is kept (it still carries the shipped default for the Translations
 * UI); only an active override is reset. This module stores no translation
 * rows of its own; the reset applies to overrides of this module's keys in
 * the shared `translations` table.
 * @param db - database handle.
 * @param input - locale, domain, context and source key of the override.
 * @returns `true` when an active override was reset.
 */
export async function resetTranslation(db: Db, input: ResetTranslationInput): Promise<boolean> {
  const context = input.context ?? "";
  const result = await db.sql`UPDATE translations SET value = default_value, is_override = 0
    WHERE locale = ${input.locale} AND domain = ${input.domain} AND context = ${context}
    AND source_key = ${input.sourceKey} AND is_override = 1`;
  return result.count > 0;
}
