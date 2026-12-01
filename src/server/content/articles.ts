/** Article storage shared by the RPC layer and public rendering. Bodies are sanitized on save. */
import { type Db, fromDbTime, likeEscape, newId, toDbTime, toNumber } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import { sanitizeHtml } from "./sanitize";
import { indexEntity, SEARCH_FIELD_WEIGHTS, searchIndexed, syncSearchIndex, tokenize } from "./search-index";

/** Article kinds. */
export const ARTICLE_TYPES = ["post", "page", "announcement"] as const;
/** Article kind. */
export type ArticleType = (typeof ARTICLE_TYPES)[number];
/** Editorial states. */
export const ARTICLE_STATUSES = ["draft", "pending_review", "published", "scheduled", "trash"] as const;
/** Editorial state. */
export type ArticleStatus = (typeof ARTICLE_STATUSES)[number];

/** Article as exposed to the panel and themes. */
export interface Article {
  id: string;
  type: ArticleType;
  title: string;
  slug: string;
  excerpt: string | null;
  body: string;
  status: ArticleStatus;
  authorId: string | null;
  author: string;
  seoTitle: string | null;
  seoDescription: string | null;
  canonicalUrl: string | null;
  noindex: boolean;
  publishedAt: string | null;
  updatedAt: string | null;
  /** Cover media id (`articles.cover_media_id`), or `null`. */
  coverMediaId: string | null;
  /** Public attachment URL of the cover, or `null` when there is none or it is private. */
  cover: string | null;
  url: string;
}

/** Public URL of an article. */
export const articleUrl = (type: ArticleType, slug: string): string =>
  type === "announcement" ? `/announcements/${slug}` : `/${type}/${slug}`;

/** Taxonomy a `terms` row belongs to (`terms.taxonomy`, migration 0001). */
export type Taxonomy = "category" | "tag";

/** One row of the `terms` table: a category or tag articles link to via `article_terms`. */
export interface Term {
  id: string;
  taxonomy: Taxonomy;
  slug: string;
  name: string;
}

const toTerm = (r: Record<string, unknown>): Term => ({
  id: String(r.id),
  taxonomy: r.taxonomy as Taxonomy,
  slug: String(r.slug),
  name: String(r.name),
});

/**
 * Finds one taxonomy term by its URL slug.
 * @returns the term, or `null` when no term with that taxonomy/slug exists.
 */
export async function findTerm(db: Db, taxonomy: Taxonomy, slug: string): Promise<Term | null> {
  const rows = await db.sql`SELECT * FROM terms WHERE taxonomy = ${taxonomy} AND slug = ${slug}`;
  return rows[0] ? toTerm(rows[0] as Record<string, unknown>) : null;
}

/**
 * Lists the terms attached to one article, categories first, then tags.
 * @returns terms in slug order within each taxonomy.
 */
export async function listTermsForArticle(db: Db, articleId: string): Promise<Term[]> {
  const rows = await db.sql`SELECT t.* FROM terms t
    JOIN article_terms at ON at.term_id = t.id
    WHERE at.article_id = ${articleId}
    ORDER BY CASE WHEN t.taxonomy = 'category' THEN 0 ELSE 1 END, t.slug`;
  return (rows as Record<string, unknown>[]).map(toTerm);
}

/**
 * Lists publicly visible articles carrying one taxonomy term, newest first.
 * @returns the term plus its page of articles and total, or `null` when the term does not exist.
 */
export async function listPublicByTerm(
  db: Db,
  taxonomy: Taxonomy,
  slug: string,
  limit: number,
  offset = 0,
): Promise<{ term: Term; items: Article[]; total: number } | null> {
  const term = await findTerm(db, taxonomy, slug);
  if (!term) {
    return null;
  }
  const join = db.sql`JOIN article_terms at ON at.article_id = a.id
    JOIN terms t ON t.id = at.term_id AND t.taxonomy = ${taxonomy} AND t.slug = ${slug}`;
  const rows = await db.sql`${SELECT(db)} ${join} WHERE ${visible(db)}
    ORDER BY a.published_at DESC, a.id DESC LIMIT ${limit} OFFSET ${offset}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM articles a ${join} WHERE ${visible(db)}`;
  return { term, items: (rows as Record<string, unknown>[]).map(toArticle), total: toNumber(count?.n) };
}

const SELECT = (db: Db) => db.sql`
  SELECT a.*, u.display_name AS author_name, m.storage_path AS cover_path, m.is_public AS cover_is_public
  FROM articles a LEFT JOIN users u ON u.id = a.author_id
  LEFT JOIN media m ON m.id = a.cover_media_id`;

function toArticle(r: Record<string, unknown>): Article {
  const type = r.article_type as ArticleType;
  const slug = String(r.slug);
  return {
    id: String(r.id),
    type,
    title: String(r.title),
    slug,
    excerpt: (r.excerpt as string | null) ?? null,
    body: String(r.body),
    status: r.status as ArticleStatus,
    authorId: (r.author_id as string | null) ?? null,
    author: (r.author_name as string | null) ?? "",
    seoTitle: (r.seo_title as string | null) ?? null,
    seoDescription: (r.seo_description as string | null) ?? null,
    canonicalUrl: (r.canonical_url as string | null) ?? null,
    noindex: Number(r.noindex) === 1,
    publishedAt: fromDbTime(r.published_at),
    updatedAt: fromDbTime(r.updated_at),
    coverMediaId: (r.cover_media_id as string | null) ?? null,
    // Private covers are never exposed to the public: only public media get a URL.
    cover:
      (r.cover_path as string | null) !== null && Number(r.cover_is_public) === 1
        ? `/attachments/${String(r.cover_path)}`
        : null,
    url: articleUrl(type, slug),
  };
}

/** Condition for articles visible to the public right now (published or due scheduled). */
const visible = (db: Db) =>
  db.sql`a.status IN ('published', 'scheduled') AND a.published_at IS NOT NULL AND a.published_at <= ${toDbTime(new Date())}`;

/** Lists publicly visible articles of one type, newest first. */
export async function listPublic(db: Db, type: ArticleType, limit: number, offset = 0) {
  const rows = await db.sql`${SELECT(db)} WHERE a.article_type = ${type} AND ${visible(db)}
    ORDER BY a.published_at DESC, a.id DESC LIMIT ${limit} OFFSET ${offset}`;
  const [count] =
    await db.sql`SELECT COUNT(*) AS n FROM articles a WHERE a.article_type = ${type} AND ${visible(db)}`;
  return { items: (rows as Record<string, unknown>[]).map(toArticle), total: toNumber(count?.n) };
}

/** Finds a publicly visible article by type and slug. */
export async function findPublic(db: Db, type: ArticleType, slug: string): Promise<Article | null> {
  const rows =
    await db.sql`${SELECT(db)} WHERE a.article_type = ${type} AND a.slug = ${slug} AND ${visible(db)}`;
  return rows[0] ? toArticle(rows[0]) : null;
}

/** Case-insensitive title/body search across visible articles, ranked by FTS score. */
export async function searchPublic(db: Db, term: string, limit = 20): Promise<Article[]> {
  const tokens = tokenize(term);
  if (tokens.length === 0) {
    return searchPublicLike(db, term, limit);
  }
  await syncSearchIndex(db, ["article"]);
  const scored = await searchIndexed(db, "article", tokens);
  if (scored.length === 0) {
    return [];
  }
  const ids = scored.map((s) => s.entityId);
  const rows = await db.sql`${SELECT(db)} WHERE a.id IN ${db.sql(ids)} AND ${visible(db)}
    ORDER BY a.published_at DESC`;
  const byId = new Map((rows as Record<string, unknown>[]).map((r) => [String(r.id), r]));
  const scoreById = new Map(scored.map((s) => [s.entityId, s.score]));
  const ranked = scored
    .map((s) => byId.get(s.entityId))
    .filter((r): r is Record<string, unknown> => r !== undefined)
    .map(toArticle)
    .sort(
      (a, b) =>
        (scoreById.get(b.id) ?? 0) - (scoreById.get(a.id) ?? 0) ||
        (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
    );
  return ranked.slice(0, limit);
}

/** LIKE fallback for token-less queries (a lone "%", "_" or other punctuation). */
async function searchPublicLike(db: Db, term: string, limit: number): Promise<Article[]> {
  const pattern = `%${likeEscape(term.toLowerCase())}%`;
  const rows = await db.sql`${SELECT(db)} WHERE ${visible(db)}
    AND (LOWER(a.title) LIKE ${pattern} ESCAPE '!' OR LOWER(a.body) LIKE ${pattern} ESCAPE '!')
    ORDER BY a.published_at DESC LIMIT ${limit}`;
  return (rows as Record<string, unknown>[]).map(toArticle);
}

/** Paginated variant of {@link searchPublic}, with a total for the search view's pagination. */
export async function searchPublicPage(
  db: Db,
  term: string,
  limit: number,
  offset = 0,
): Promise<{ items: Article[]; total: number }> {
  const tokens = tokenize(term);
  if (tokens.length === 0) {
    return searchPublicPageLike(db, term, limit, offset);
  }
  await syncSearchIndex(db, ["article"]);
  const scored = await searchIndexed(db, "article", tokens);
  if (scored.length === 0) {
    return { items: [], total: 0 };
  }
  const ids = scored.map((s) => s.entityId);
  const rows = await db.sql`${SELECT(db)} WHERE a.id IN ${db.sql(ids)} AND ${visible(db)}
    ORDER BY a.published_at DESC`;
  const byId = new Map((rows as Record<string, unknown>[]).map((r) => [String(r.id), r]));
  const scoreById = new Map(scored.map((s) => [s.entityId, s.score]));
  const ranked = scored
    .map((s) => byId.get(s.entityId))
    .filter((r): r is Record<string, unknown> => r !== undefined)
    .map(toArticle)
    .sort(
      (a, b) =>
        (scoreById.get(b.id) ?? 0) - (scoreById.get(a.id) ?? 0) ||
        (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
    );
  return { items: ranked.slice(offset, offset + limit), total: ranked.length };
}

/** LIKE fallback for the paginated token-less query path. */
async function searchPublicPageLike(
  db: Db,
  term: string,
  limit: number,
  offset: number,
): Promise<{ items: Article[]; total: number }> {
  const pattern = `%${likeEscape(term.toLowerCase())}%`;
  const where = db.sql`WHERE ${visible(db)}
    AND (LOWER(a.title) LIKE ${pattern} ESCAPE '!' OR LOWER(a.body) LIKE ${pattern} ESCAPE '!')`;
  const rows = await db.sql`${SELECT(db)} ${where}
    ORDER BY a.published_at DESC LIMIT ${limit} OFFSET ${offset}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM articles a ${where}`;
  return { items: (rows as Record<string, unknown>[]).map(toArticle), total: toNumber(count?.n) };
}

/** Panel listing filters. */
export interface ArticleFilter {
  type?: ArticleType | undefined;
  status?: ArticleStatus | undefined;
  authorId?: string | undefined;
  limit: number;
  offset: number;
}

/** Lists articles for the panel (all states). */
export async function listArticles(db: Db, f: ArticleFilter) {
  const where = db.sql`WHERE 1 = 1
    ${f.type ? db.sql`AND a.article_type = ${f.type}` : db.sql``}
    ${f.status ? db.sql`AND a.status = ${f.status}` : db.sql`AND a.status <> 'trash'`}
    ${f.authorId ? db.sql`AND a.author_id = ${f.authorId}` : db.sql``}`;
  const rows =
    await db.sql`${SELECT(db)} ${where} ORDER BY a.updated_at DESC, a.id DESC LIMIT ${f.limit} OFFSET ${f.offset}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM articles a ${where}`;
  return { items: (rows as Record<string, unknown>[]).map(toArticle), total: toNumber(count?.n) };
}

/** Loads one article by id regardless of state. */
export async function getArticle(db: Db, id: string): Promise<Article | null> {
  const rows = await db.sql`${SELECT(db)} WHERE a.id = ${id}`;
  return rows[0] ? toArticle(rows[0]) : null;
}

/** Editable article fields. */
export interface ArticleInput {
  type: ArticleType;
  title: string;
  slug: string;
  excerpt: string | null;
  body: string;
  status: ArticleStatus;
  seoTitle: string | null;
  seoDescription: string | null;
  canonicalUrl: string | null;
  noindex: boolean;
  publishedAt: string | null;
}

/** True when another article of the same type already uses the slug. */
export async function slugTaken(
  db: Db,
  type: ArticleType,
  slug: string,
  exceptId: string | null,
): Promise<boolean> {
  const rows = await db.sql`SELECT id FROM articles WHERE article_type = ${type} AND slug = ${slug}
    ${exceptId ? db.sql`AND id <> ${exceptId}` : db.sql``}`;
  return rows.length > 0;
}

/** Largest stored body; MySQL `TEXT` holds 65,535 bytes. */
export const ARTICLE_BODY_MAX_BYTES = 65_535;

/**
 * Inserts or updates an article. Publishing without a date stamps the current time.
 * @returns the stored article.
 */
export async function saveArticle(
  db: Db,
  id: string | null,
  input: ArticleInput,
  authorId: string,
): Promise<Article> {
  const body = await sanitizeHtml(input.body);
  if (Buffer.byteLength(body) > ARTICLE_BODY_MAX_BYTES) {
    throw new RpcError(RPC_ERRORS.invalidParams, "Invalid params: body exceeds 64 KiB", { field: "body" });
  }
  const now = new Date();
  const publishedAt =
    input.publishedAt !== null
      ? toDbTime(new Date(input.publishedAt))
      : input.status === "published"
        ? toDbTime(now)
        : null;
  const noindex = input.noindex ? 1 : 0;
  const articleId = id ?? newId();
  if (id) {
    await db.sql`UPDATE articles SET article_type = ${input.type}, title = ${input.title}, slug = ${input.slug},
      excerpt = ${input.excerpt}, body = ${body}, status = ${input.status}, seo_title = ${input.seoTitle},
      seo_description = ${input.seoDescription}, canonical_url = ${input.canonicalUrl}, noindex = ${noindex},
      published_at = ${publishedAt}, updated_at = ${toDbTime(now)} WHERE id = ${id}`;
  } else {
    await db.sql`INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, author_id, seo_title,
      seo_description, canonical_url, noindex, published_at, created_at, updated_at)
      VALUES (${articleId}, ${input.type}, ${input.title}, ${input.slug}, ${input.excerpt}, ${body}, ${input.status},
      ${authorId}, ${input.seoTitle}, ${input.seoDescription}, ${input.canonicalUrl}, ${noindex}, ${publishedAt},
      ${toDbTime(now)}, ${toDbTime(now)})`;
  }
  const saved = await getArticle(db, articleId);
  if (!saved) {
    throw new Error("Article vanished after save");
  }
  // Keep the portable FTS index in step with the stored (sanitized) text.
  await indexEntity(db, "article", articleId, [
    { text: saved.title, weight: SEARCH_FIELD_WEIGHTS.title },
    { text: saved.excerpt, weight: SEARCH_FIELD_WEIGHTS.excerpt },
    { text: saved.body, weight: SEARCH_FIELD_WEIGHTS.body },
  ]);
  return saved;
}
