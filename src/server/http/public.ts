/**
 * Server-rendered public site. Each route loads data, builds a {@link ThemeContext} and renders a
 * logical view through the active theme's template hierarchy.
 */
import type { ModuleKey, Settings } from "../../shared/settings";
import { resolveTemplate, type TemplateName, type ThemeContext } from "../../shared/theme";
import { type Article, type ArticleType, findPublic, listPublic, searchPublic } from "../content/articles";
import { findEvent, upcomingAgenda, upcomingEvents } from "../content/events";
import type { Db } from "../db";
import type { LoadedTheme } from "./theme-loader";

/** Inputs for rendering one public request. */
export interface PublicRequest {
  db: Db;
  site: Settings;
  modules: Record<ModuleKey, boolean>;
  theme: LoadedTheme;
  url: URL;
  nonce: string;
}

/** A rendered page plus its HTTP status. */
export interface PublicPage {
  status: number;
  html: string;
}

const PAGE_SIZE = 12;

/** Public route prefixes owned by a module; navigation to them is hidden while it is off. */
const MODULE_ROUTES: readonly [string, ModuleKey][] = [
  ["/events", "events"],
  ["/agenda", "agenda"],
  ["/archive/careers", "careers"],
];

function moduleOff(modules: Record<ModuleKey, boolean>, url: string): boolean {
  const path = url.split(/[?#]/, 1)[0] ?? url;
  return MODULE_ROUTES.some(
    ([prefix, key]) => !modules[key] && (path === prefix || path.startsWith(`${prefix}/`)),
  );
}

const TYPE_LABEL: Record<ArticleType, string> = {
  post: "Stories",
  page: "Page",
  announcement: "Announcement",
};

/** Shapes an article for `post-card` and list templates. */
const card = (a: Article) => ({
  title: a.title,
  slug: a.slug,
  url: a.url,
  body: a.excerpt ?? a.body,
  excerpt: a.excerpt,
  author: a.author,
  category: TYPE_LABEL[a.type],
  cover: "",
  audience: "",
  published_at: a.publishedAt,
  updated_at: a.updatedAt,
});

const entry = (a: Article) => ({ ...card(a), body: a.body, type: a.type, tags: [] as string[] });

function baseContext(
  req: PublicRequest,
  view: TemplateName,
  seo: Partial<ThemeContext["seo"]>,
): ThemeContext {
  const { site, url } = req;
  const path = url.pathname;
  return {
    site: {
      name: site.siteName,
      short: site.siteShortName,
      tagline: site.siteTagline,
      url: site.siteUrl,
      lang: site.siteLanguage,
      year: new Date().getUTCFullYear(),
      navigation: site.publicNavigation
        .filter((n) => !moduleOff(req.modules, n.url))
        .map((n) => ({
          label: n.label,
          url: n.url,
          active: n.url === "/" ? path === "/" : path === n.url || path.startsWith(`${n.url}/`),
        })),
      modules: req.modules,
    },
    theme: { policy: site.themePolicy, default: site.defaultTheme },
    seo: { title: site.siteName, description: site.siteTagline, path, type: "website", ...seo },
    csp_nonce: req.nonce,
    template: view,
  };
}

function render(
  req: PublicRequest,
  view: TemplateName,
  status: number,
  seo: Partial<ThemeContext["seo"]>,
  data: object,
): PublicPage {
  const ctx = { ...baseContext(req, view, seo), ...data };
  ctx.template = resolveTemplate(view, req.theme.runtime.available).resolved;
  return { status, html: req.theme.runtime.render(view, ctx).html };
}

const pageTitle = (site: Settings, title: string) => `${title} — ${site.siteName}`;

function pageNumber(url: URL): number {
  const n = Number(url.searchParams.get("page") ?? 1);
  return Number.isInteger(n) && n >= 1 && n <= 10_000 ? n : 1;
}

/** Renders the 404 view; the last path segment becomes the suggested search query. */
export function notFound(req: PublicRequest): PublicPage {
  const query = decodeURIComponent(req.url.pathname.split("/").filter(Boolean).at(-1) ?? "")
    .replace(/[-_]+/g, " ")
    .slice(0, 80);
  return render(
    req,
    query ? "404-search" : "404",
    404,
    { title: pageTitle(req.site, "Not found"), noindex: true },
    { query },
  );
}

/** Renders the maintenance view. */
export function maintenancePage(req: PublicRequest, retryAfter: number): PublicPage {
  return render(
    req,
    "maintenance",
    503,
    { title: pageTitle(req.site, "Maintenance"), noindex: true },
    {
      maintenance: { retry_after: retryAfter, until: null },
    },
  );
}

/** Renders the generic error view carrying the correlation id. */
export function errorPage(req: PublicRequest, correlationId: string): PublicPage {
  return render(
    req,
    "error",
    500,
    { title: pageTitle(req.site, "Something went wrong"), noindex: true },
    {
      error: { correlation_id: correlationId },
    },
  );
}

async function articlePage(req: PublicRequest, type: ArticleType, slug: string): Promise<PublicPage> {
  const article = await findPublic(req.db, type, slug);
  if (!article) return notFound(req);
  const related =
    type === "post"
      ? (await listPublic(req.db, "post", 4)).items.filter((a) => a.id !== article.id).slice(0, 3)
      : [];
  const seo = {
    title: pageTitle(req.site, article.seoTitle ?? article.title),
    description: article.seoDescription ?? article.excerpt ?? req.site.siteTagline,
    type: "article",
    noindex: article.noindex,
    ...(article.canonicalUrl ? { canonical: article.canonicalUrl } : {}),
  };
  return render(req, type, 200, seo, { entry: entry(article), related: related.map(card) });
}

async function listPage(
  req: PublicRequest,
  type: ArticleType,
  view: TemplateName,
  title: string,
  description: string,
) {
  const page = pageNumber(req.url);
  const { items, total } = await listPublic(req.db, type, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  if (page > 1 && items.length === 0) return notFound(req);
  return render(
    req,
    view,
    200,
    { title: pageTitle(req.site, title), description },
    {
      archive: { kind: TYPE_LABEL[type], title, description },
      items: items.map(card),
      pagination: { page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), base: req.url.pathname },
    },
  );
}

/**
 * Routes a public GET request.
 * @returns the rendered page, or the 404 view for unknown paths and disabled modules.
 */
export async function renderPublic(req: PublicRequest): Promise<PublicPage> {
  const { db, site, url, modules } = req;
  const parts = url.pathname.split("/").filter(Boolean);
  const [first, second, extra] = parts;
  if (extra !== undefined) return notFound(req);

  if (!first) {
    const [posts, announcements, events] = await Promise.all([
      listPublic(db, "post", 6),
      listPublic(db, "announcement", 3),
      modules.events ? upcomingEvents(db, site.siteLanguage, 3) : Promise.resolve([]),
    ]);
    return render(
      req,
      "index",
      200,
      {},
      {
        posts: posts.items.map(card),
        announcements: announcements.items.map(card),
        events,
        stats: [],
      },
    );
  }
  if ((first === "post" || first === "page") && second) return articlePage(req, first, second);
  if (first === "announcements")
    return second
      ? articlePage(req, "announcement", second)
      : listPage(
          req,
          "announcement",
          "announcements",
          "Announcements",
          `Official notices from ${site.siteName}.`,
        );
  if (first === "archive" && (second === undefined || second === "stories"))
    return listPage(
      req,
      "post",
      "archive",
      "Stories",
      `News and stories from the ${site.siteShortName} community.`,
    );
  if (first === "search" && !second) {
    const query = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
    const results = query ? await searchPublic(db, query) : [];
    return render(
      req,
      "search",
      200,
      { title: pageTitle(site, query ? `Search: ${query}` : "Search"), noindex: true },
      {
        query,
        results: results.map((a) => ({ ...card(a), kind: TYPE_LABEL[a.type] })),
      },
    );
  }
  if (first === "events" && modules.events) {
    if (!second) {
      const items = await upcomingEvents(db, site.siteLanguage);
      return render(req, "events", 200, { title: pageTitle(site, "Events") }, { items });
    }
    const event = await findEvent(db, second, site.siteLanguage);
    if (!event) return notFound(req);
    return render(
      req,
      "event",
      200,
      { title: pageTitle(site, event.title), description: event.summary, type: "event" },
      { entry: event },
    );
  }
  if (first === "agenda" && !second && modules.agenda) {
    const items = await upcomingAgenda(db, site.siteLanguage);
    return render(req, "agenda", 200, { title: pageTitle(site, "Agenda") }, { items });
  }
  return notFound(req);
}
