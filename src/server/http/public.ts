/**
 * Server-rendered public site. Each route loads data, builds a {@link ThemeContext} and renders a
 * logical view through the active theme's template hierarchy.
 *
 * Locale routing is `prefix_optional` (see {@link resolveLocalePrefix}): `/id/...` and `/en/...`
 * render in that locale, an unprefixed path renders in the default locale, and an unknown
 * locale-looking prefix (e.g. `/fr/...`) renders the 404 view instead of crashing.
 * When `site.localeRoutingMode` is `cookie_header`, the locale comes from the `locale`
 * cookie (falling back to `Accept-Language`, then the default locale) and URL prefixes
 * are not stripped.
 */
import type { ModuleKey, Settings } from "../../shared/settings";
import {
  DEFAULT_LOCALE,
  DEFAULT_TIMEZONE,
  resolveTemplate,
  type TemplateName,
  type ThemeContext,
} from "../../shared/theme";
import {
  type Article,
  type ArticleType,
  findPublic,
  listPublic,
  searchPublicPage,
} from "../content/articles";
import { type EmploymentType, listJobs } from "../content/careers";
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
  /** Raw `Cookie` header, used only when `localeRoutingMode` is `cookie_header`. */
  cookieHeader?: string;
  /** Raw `Accept-Language` header, fallback for `cookie_header` routing. */
  acceptLanguage?: string;
  /** Effective request locale, resolved by {@link renderPublic}; unset before routing. */
  locale?: string;
  /** Enabled locales, resolved by {@link renderPublic}; unset before routing. */
  enabledLocales?: string[];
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

/** Employment-type labels for careers cards (same shape as {@link TYPE_LABEL}). */
const EMPLOYMENT_LABEL: Record<EmploymentType, string> = {
  full_time: "Full-time",
  part_time: "Part-time",
  contract: "Contract",
  internship: "Internship",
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

/** Result of {@link resolveLocalePrefix}. */
export interface LocaleRouting {
  /** Effective locale for this request (the prefix, or the default locale). */
  locale: string;
  /** Path with a recognized locale prefix stripped (`/en/search` → `/search`). */
  strippedPath: string;
  /** True when the first segment looks like a locale tag but is not enabled. */
  unknownLocale: boolean;
  /** Enabled locales, in preference order (default first). */
  enabledLocales: string[];
}

/**
 * Resolves `prefix_optional` locale routing for one path.
 * @param pathname - request path, e.g. `/en/archive/stories`.
 * @param enabledLocales - locales the active theme supports.
 * @param defaultLocale - locale used when the path carries no prefix.
 * @returns the effective locale, the locale-stripped path, and whether the prefix was unknown.
 */
export function resolveLocalePrefix(
  pathname: string,
  enabledLocales: readonly string[],
  defaultLocale: string,
): LocaleRouting {
  const segments = pathname.split("/").filter(Boolean);
  const first = segments[0];
  if (first !== undefined && enabledLocales.includes(first)) {
    return {
      locale: first,
      strippedPath: `/${segments.slice(1).join("/")}`,
      unknownLocale: false,
      enabledLocales: [...enabledLocales],
    };
  }
  // A two-letter (optionally region-qualified) first segment that is not enabled is an
  // unknown locale prefix, not a route: /fr/... must 404 rather than route as content.
  const unknownLocale = first !== undefined && /^[a-z]{2}(-[A-Z]{2})?$/.test(first);
  return {
    locale: defaultLocale,
    strippedPath: pathname === "" ? "/" : pathname,
    unknownLocale,
    enabledLocales: [...enabledLocales],
  };
}

/**
 * Resolves the locale from a `Cookie` header (`locale` or `alumnigrad_locale`).
 * @param cookieHeader - raw `Cookie` header value, if any.
 * @param enabledLocales - locales the active theme supports.
 * @param defaultLocale - locale used when the cookie carries no enabled locale.
 * @returns the cookie locale when enabled, otherwise `defaultLocale`.
 */
export function resolveLocaleFromCookie(
  cookieHeader: string | undefined,
  enabledLocales: readonly string[],
  defaultLocale: string,
): string {
  if (!cookieHeader) return defaultLocale;
  for (const part of cookieHeader.split(";")) {
    const [rawName, ...rest] = part.trim().split("=");
    const name = rawName?.trim();
    if (name !== "locale" && name !== "alumnigrad_locale") continue;
    const value = decodeURIComponent(rest.join("=").trim());
    if (enabledLocales.includes(value)) return value;
  }
  return defaultLocale;
}

/**
 * Resolves the locale from an `Accept-Language` header, honouring `q` weights.
 * @param header - raw `Accept-Language` header value, if any.
 * @param enabledLocales - locales the active theme supports.
 * @param defaultLocale - locale used when no offered language is enabled.
 * @returns the best enabled locale, or `defaultLocale`.
 */
export function resolveLocaleFromAcceptLanguage(
  header: string | undefined,
  enabledLocales: readonly string[],
  defaultLocale: string,
): string {
  if (!header) return defaultLocale;
  const candidates = header
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const qParam = params.find((p) => p.trim().startsWith("q="));
      const q = qParam === undefined ? 1 : Number(qParam.trim().slice(2));
      return { tag: tag?.trim().toLowerCase() ?? "", q: Number.isFinite(q) ? q : 0 };
    })
    .filter((c) => c.tag !== "" && c.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { tag } of candidates) {
    const base = tag.split("-")[0];
    if (base !== undefined && enabledLocales.includes(base)) return base;
    if (enabledLocales.includes(tag)) return tag;
  }
  return defaultLocale;
}

/**
 * Lists the locales the active theme supports, default locale first and de-duplicated.
 * Settings win: `site.enabledLocales` / `site.defaultLocale` are canonical (SKILL §3);
 * the theme manifest only supplies a fallback when settings carry nothing.
 * @param theme - loaded theme carrying the manifest's `supportedLocales` / `defaultLocale`.
 * @param site - site settings; `siteLanguage` is the legacy fallback default locale.
 */
export function enabledLocalesFor(theme: LoadedTheme, site: Settings): string[] {
  const defaultLocale =
    site.defaultLocale ?? theme.manifest.defaultLocale ?? site.siteLanguage ?? DEFAULT_LOCALE;
  const supported =
    site.enabledLocales !== undefined && site.enabledLocales.length > 0
      ? site.enabledLocales
      : (theme.manifest.supportedLocales ?? [defaultLocale]);
  return [defaultLocale, ...supported.filter((locale) => locale !== defaultLocale)];
}

function baseContext(
  req: PublicRequest,
  view: TemplateName,
  seo: Partial<ThemeContext["seo"]>,
): ThemeContext {
  const { site, url } = req;
  const path = url.pathname;
  const lang = req.locale ?? site.defaultLocale ?? site.siteLanguage ?? DEFAULT_LOCALE;
  const locales = req.enabledLocales ?? [lang];
  return {
    site: {
      name: site.siteName,
      short: site.siteShortName,
      tagline: site.siteTagline,
      logoUrl: site.siteLogoUrl,
      url: site.siteUrl,
      lang,
      // Institutional default timezone (settings.defaultTimezone); per-user/member
      // overrides resolve in the client via resolveTimezone (src/shared/timezones.ts).
      timezone: site.defaultTimezone ?? DEFAULT_TIMEZONE,
      locales,
      enabledLocales: locales,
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
    locale: lang,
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
 * Routes a public GET request, applying locale routing first. In `prefix_optional`
 * mode a leading `/<locale>/` segment (when enabled) is stripped and becomes the
 * request locale, an unprefixed path keeps the default locale, and an unknown locale
 * prefix renders 404. In `cookie_header` mode the locale comes from the `locale`
 * cookie (then `Accept-Language`, then the default) and the path is not stripped.
 * @returns the rendered page, or the 404 view for unknown paths and disabled modules.
 */
export async function renderPublic(req: PublicRequest): Promise<PublicPage> {
  const { db, site, url, modules } = req;
  const enabledLocales = enabledLocalesFor(req.theme, site);
  const defaultLocale = enabledLocales[0] ?? DEFAULT_LOCALE;
  const routing =
    site.localeRoutingMode === "cookie_header"
      ? {
          // A cookie locale (even the default one) wins; without any cookie the
          // Accept-Language header decides, then the default locale.
          locale:
            req.cookieHeader !== undefined && /(?:^|;\s*)(?:locale|alumnigrad_locale)=/.test(req.cookieHeader)
              ? resolveLocaleFromCookie(req.cookieHeader, enabledLocales, defaultLocale)
              : resolveLocaleFromAcceptLanguage(req.acceptLanguage, enabledLocales, defaultLocale),
          strippedPath: url.pathname === "" ? "/" : url.pathname,
          unknownLocale: false,
          enabledLocales,
        }
      : resolveLocalePrefix(url.pathname, enabledLocales, defaultLocale);
  // Downstream routing, SEO paths and navigation all see the locale-stripped path;
  // the locale itself travels on the request so baseContext can set site.lang/timezone.
  const localized: PublicRequest = {
    ...req,
    url: new URL(`${routing.strippedPath}${url.search}`, url),
    locale: routing.locale,
    enabledLocales: routing.enabledLocales,
  };
  if (routing.unknownLocale) return notFound(localized);

  const parts = localized.url.pathname.split("/").filter(Boolean);
  const [first, second, extra] = parts;
  if (extra !== undefined) return notFound(localized);

  if (!first) {
    const [posts, announcements, events] = await Promise.all([
      listPublic(db, "post", 6),
      listPublic(db, "announcement", 3),
      modules.events ? upcomingEvents(db, localized.locale ?? defaultLocale, 3) : Promise.resolve([]),
    ]);
    return render(
      localized,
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
  if ((first === "post" || first === "page") && second) return articlePage(localized, first, second);
  if (first === "announcements")
    return second
      ? articlePage(localized, "announcement", second)
      : listPage(
          localized,
          "announcement",
          "announcements",
          "Announcements",
          `Official notices from ${site.siteName}.`,
        );
  if (first === "archive" && (second === undefined || second === "stories"))
    return listPage(
      localized,
      "post",
      "archive",
      "Stories",
      `News and stories from the ${site.siteShortName} community.`,
    );
  if (first === "archive" && second === "careers" && modules.careers) {
    const page = pageNumber(localized.url);
    // `listJobs` is keyset-paginated, so one call fetches the first `page`
    // windows and the requested window is sliced out, keeping the archive's
    // `?page=` links working. The page cap bounds that fetch (100 × 12 rows).
    if (page > 100) return notFound(localized);
    const { items, total } = await listJobs(db, {
      status: "open",
      limit: PAGE_SIZE * page,
      locale: localized.locale ?? defaultLocale,
    });
    const jobs = items.slice((page - 1) * PAGE_SIZE);
    if (page > 1 && jobs.length === 0) return notFound(localized);
    return render(
      localized,
      "archive",
      200,
      { title: pageTitle(site, "Careers"), description: "Open roles shared by the alumni community." },
      {
        archive: {
          kind: "Careers",
          title: "Careers",
          description: "Open roles shared by the alumni community.",
        },
        items: jobs.map((job) => {
          const summary = [job.company, job.location ?? "", EMPLOYMENT_LABEL[job.employmentType]]
            .filter((part) => part !== "")
            .join(" · ");
          return {
            title: job.title,
            slug: job.id,
            // No public job detail page exists; cards link back to the archive.
            url: "/archive/careers",
            body: summary,
            excerpt: summary,
            author: job.company,
            category: "Careers",
            cover: "",
            audience: "",
            published_at: job.postedAt,
            updated_at: job.postedAt,
          };
        }),
        pagination: {
          page,
          pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
          base: localized.url.pathname,
        },
      },
    );
  }
  if (first === "search" && !second) {
    const query = (localized.url.searchParams.get("q") ?? "").trim().slice(0, 120);
    const page = pageNumber(localized.url);
    const { items, total } = query
      ? await searchPublicPage(db, query, PAGE_SIZE, (page - 1) * PAGE_SIZE)
      : { items: [], total: 0 };
    if (page > 1 && items.length === 0) return notFound(localized);
    return render(
      localized,
      "search",
      200,
      { title: pageTitle(site, query ? `Search: ${query}` : "Search"), noindex: true },
      {
        query,
        total,
        results: items.map((a) => ({ ...card(a), kind: TYPE_LABEL[a.type] })),
        pagination: { page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), base: localized.url.pathname },
      },
    );
  }
  if (first === "events" && modules.events) {
    if (!second) {
      const items = await upcomingEvents(db, localized.locale ?? defaultLocale);
      return render(localized, "events", 200, { title: pageTitle(site, "Events") }, { items });
    }
    const event = await findEvent(db, second, localized.locale ?? defaultLocale);
    if (!event) return notFound(localized);
    return render(
      localized,
      "event",
      200,
      { title: pageTitle(site, event.title), description: event.summary, type: "event" },
      { entry: event },
    );
  }
  if (first === "agenda" && !second && modules.agenda) {
    const items = await upcomingAgenda(db, localized.locale ?? defaultLocale);
    return render(localized, "agenda", 200, { title: pageTitle(site, "Agenda") }, { items });
  }
  return notFound(localized);
}
