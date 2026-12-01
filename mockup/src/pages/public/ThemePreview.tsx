import { useEffect, useMemo, useRef, useState } from "react";
import { LuChevronDown, LuEye, LuLayoutDashboard, LuMonitor, LuSmartphone, LuUser } from "react-icons/lu";
import { localeFlag } from "../../../../src/shared/i18n";
import { cx, paginate, Segmented, Switch } from "../../components/ui";
import { type Article, agendas, events, formatIDR, INSTITUTION } from "../../lib/fixtures";
import { Link, navigate, type Route } from "../../lib/router";
import { useStore } from "../../lib/store";
import {
  OPTIONAL_TEMPLATES,
  type PreviewContext,
  renderView,
  TEMPLATE_HIERARCHY,
  type TemplateName,
} from "../../lib/theme-engine";

const ALL: TemplateName[] = Object.keys(TEMPLATE_HIERARCHY) as TemplateName[];

const url = (a: Article) =>
  a.type === "post" ? `/post/${a.slug}` : a.type === "page" ? `/page/${a.slug}` : `/announcements/${a.slug}`;
const asCard = (a: Article) => ({ ...a, url: url(a), published_at: a.publishedAt, updated_at: a.updatedAt });

/** Sample routes for each view so reviewers can jump between templates. */
export const SAMPLE_ROUTES: Record<TemplateName, string> = {
  index: "/",
  landing: "/page/about-the-alumni-association?view=landing",
  singular: "/page/code-of-conduct?view=singular",
  post: "/post/class-of-2016-reunion-recap-10-years-of-impact",
  page: "/page/about-the-alumni-association",
  announcement: "/announcements/homecoming-2026-registration-is-open",
  archive: "/archive/careers",
  announcements: "/announcements",
  search: "/search?q=alumni",
  "404": "/this-page-does-not-exist",
  "404-search": "/search?q=zzzz",
  maintenance: "/maintenance",
  error: "/error",
  agenda: "/agenda",
  events: "/events",
  event: "/events/homecoming-2026",
};

interface ViewResult {
  view: TemplateName;
  data: Record<string, unknown>;
  seo: PreviewContext["seo"];
  status: number;
}

/**
 * Reads the locale prefix of a public route (`/id/…` → `id`, `/en/…` → `en`),
 * mirroring `prefix_optional` locale routing on the server.
 * @returns the locale prefix, or `null` when the path carries none.
 */
export function routeLocale(route: Route): "id" | "en" | null {
  const first = route.path.split("/").filter(Boolean)[0];
  return first === "id" || first === "en" ? first : null;
}

/**
 * Maps a public route to a theme view and its data (mirrors the Phase 1 public router).
 * A leading enabled-locale segment (`/id/…`, `/en/…`) is stripped first, mirroring
 * `prefix_optional` locale routing on the server.
 * @returns view, data, SEO metadata and HTTP status.
 */
export function routePublic(route: Route, articles: Article[], maintenance: boolean): ViewResult {
  const { query } = route;
  const localePrefix = routeLocale(route);
  const rawSegs = route.path.split("/").filter(Boolean);
  const path = localePrefix === null ? route.path : `/${rawSegs.slice(1).join("/")}` || "/";
  const published = articles.filter((a) => a.status === "published");
  const posts = published.filter((a) => a.type === "post");
  const ann = published.filter((a) => a.type === "announcement");
  const seo = (title: string, description = INSTITUTION.tagline, type = "WebPage") => ({
    title: `${title} — ${INSTITUTION.short} Alumni`,
    description,
    path,
    type,
  });
  const segs = path.split("/").filter(Boolean);
  if (maintenance || path === "/maintenance")
    return {
      view: "maintenance",
      data: { maintenance: { until: "06:00 WIB", retry_after: 3600 } },
      seo: seo("Maintenance"),
      status: 503,
    };
  if (path === "/error")
    return {
      view: "error",
      data: { error: { correlation_id: "req_7f3a91c2e4b8" } },
      seo: seo("Error"),
      status: 500,
    };
  if (path === "/") {
    return {
      view: "index",
      data: {
        posts: posts.slice(0, 3).map(asCard),
        announcements: ann.slice(0, 3).map(asCard),
        events: events.filter((e) => e.status === "published").slice(0, 3),
        stats: [
          { value: "48k+", label: "Alumni" },
          { value: "62", label: "Countries" },
          { value: "140", label: "Events / year" },
          { value: "Rp 12B", label: "Endowment" },
        ],
      },
      seo: seo("Home", INSTITUTION.tagline, "Organization"),
      status: 200,
    };
  }
  const [a, b] = segs;
  if (a === "post" && b) {
    const entry = posts.find((p) => p.slug === b);
    if (entry)
      return {
        view: "post",
        data: {
          entry: asCard(entry),
          related: posts
            .filter((p) => p.id !== entry.id)
            .slice(0, 3)
            .map(asCard),
        },
        seo: seo(entry.title, entry.excerpt, "Article"),
        status: 200,
      };
  }
  if (a === "page" && b) {
    const entry = published.find((p) => p.type === "page" && p.slug === b);
    if (entry) {
      const requestedView = query.get("view");
      const view =
        requestedView === "landing" ? "landing" : requestedView === "singular" ? "singular" : "page";
      return {
        view,
        data: {
          entry: asCard(entry),
          ...(view === "landing" ? { landing: entry.body } : {}),
        },
        seo: seo(entry.title),
        status: 200,
      };
    }
  }
  if (a === "announcements" && !b)
    return {
      view: "announcements",
      data: { items: ann.map(asCard), pagination: { page: 1, pages: 2, base: "/announcements" } },
      seo: seo("Announcements"),
      status: 200,
    };
  if (a === "announcements" && b) {
    const entry = ann.find((p) => p.slug === b);
    if (entry)
      return { view: "announcement", data: { entry: asCard(entry) }, seo: seo(entry.title), status: 200 };
  }
  if (a === "archive" && b) {
    const items = posts.filter((p) => p.category.toLowerCase() === b || p.tags.includes(b));
    return {
      view: "archive",
      data: {
        items: (items.length ? items : posts).map(asCard),
        archive: {
          kind: "Category",
          title: b[0]?.toUpperCase() + b.slice(1),
          description: `Stories filed under ${b}.`,
        },
        pagination: { page: 1, pages: 3, base: path },
      },
      seo: seo(b),
      status: 200,
    };
  }
  if (a === "search") {
    const q = query.get("q") ?? "";
    const all = [
      ...published.map((p) => ({ kind: p.type, title: p.title, url: url(p), body: p.body })),
      ...events.map((e) => ({ kind: "event", title: e.title, url: `/events/${e.slug}`, body: e.summary })),
    ].filter((r) => q && `${r.title} ${r.body}`.toLowerCase().includes(q.toLowerCase()));
    const paged = paginate(all, Number(query.get("page") ?? 1), 10);
    return paged.items.length
      ? {
          view: "search",
          data: {
            query: q,
            results: paged.items,
            pagination: { page: paged.page, pages: paged.pages, base: "/search" },
          },
          seo: seo(`Search: ${q}`),
          status: 200,
        }
      : { view: "404-search", data: { query: q }, seo: seo("No results"), status: 404 };
  }
  if (a === "agenda" && !b) {
    const paged = paginate(
      agendas.filter((g) => g.visibility === "public"),
      Number(query.get("page") ?? 1),
      10,
    );
    return {
      view: "agenda",
      data: {
        items: paged.items,
        month_label: "December 2026",
        pagination: { page: paged.page, pages: paged.pages, base: "/agenda" },
      },
      seo: seo("Agenda"),
      status: 200,
    };
  }
  if (a === "events" && !b) {
    const paged = paginate(
      events.filter((e) => e.status !== "draft").map((e) => ({ ...e, price_label: formatIDR(e.price) })),
      Number(query.get("page") ?? 1),
      10,
    );
    return {
      view: "events",
      data: {
        items: paged.items,
        pagination: { page: paged.page, pages: paged.pages, base: "/events" },
      },
      seo: seo("Events"),
      status: 200,
    };
  }
  if (a === "events" && b) {
    const e = events.find((x) => x.slug === b);
    if (e)
      return {
        view: "event",
        data: { entry: { ...e, price_label: formatIDR(e.price) } },
        seo: seo(e.title, e.summary, "Event"),
        status: 200,
      };
  }
  return { view: "404", data: {}, seo: seo("Not found"), status: 404 };
}

/** Renders a theme view inside a sandboxed iframe and routes its links through the SPA. */
export function ThemeFrame({ html, className }: { html: string; className?: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const onLoad = () => {
      const doc = frame.contentDocument;
      if (!doc) return;
      doc.addEventListener("click", (e) => {
        const a = (e.target as HTMLElement).closest("a");
        const href = a?.getAttribute("href");
        if (href?.startsWith("/")) {
          e.preventDefault();
          navigate(href === "/agenda.ics" ? "/agenda" : href);
        }
      });
      doc.addEventListener("submit", (e) => {
        const form = e.target as HTMLFormElement;
        e.preventDefault();
        const q = new URLSearchParams(new FormData(form) as unknown as Record<string, string>).toString();
        navigate(`${form.getAttribute("action") ?? "/search"}?${q}`);
      });
    };
    frame.addEventListener("load", onLoad);
    return () => frame.removeEventListener("load", onLoad);
  }, []);
  return (
    <iframe
      ref={ref}
      title="Theme preview"
      srcDoc={html}
      sandbox="allow-same-origin allow-scripts allow-forms"
      className={cx("w-full border-0 bg-white", className)}
    />
  );
}

/**
 * Builds the shared template context from current settings, in the preview
 * locale. `site.lang` drives the `{{__}}` / `{{_n}}` / `{{_x}}` helpers, so
 * switching the preview locale re-renders the theme in that language — an
 * `id` preview must never show English strings whose `id` bundle value exists.
 */
export function useThemeContext(locale: "id" | "en"): Pick<PreviewContext, "site" | "theme" | "locale"> {
  const settings = useStore((s) => s.settings);
  const modules = useStore((s) => s.modules);
  const localeSettings = useStore((s) => s.localeSettings);
  return {
    site: {
      name: INSTITUTION.name,
      short: INSTITUTION.short,
      tagline: INSTITUTION.tagline,
      url: settings.siteUrl,
      lang: locale,
      locales: localeSettings.enabledLocales,
      enabledLocales: localeSettings.enabledLocales,
      year: 2026,
      navigation: [
        { label: "Stories", url: "/archive/stories", active: false },
        { label: "Announcements", url: "/announcements", active: false },
        { label: "Events", url: "/events", active: false },
        { label: "Agenda", url: "/agenda", active: false },
        { label: "About", url: "/page/about-the-alumni-association", active: false },
      ],
      modules,
    },
    locale,
    theme: { policy: settings.themePolicy, default: settings.defaultTheme },
  };
}

/** Public site route: renders the active `.hbs` theme with a reviewer toolbar. */
export function ThemePreview({ route }: { route: Route }) {
  const articles = useStore((s) => s.articles);
  const settings = useStore((s) => s.settings);
  const localeSettings = useStore((s) => s.localeSettings);
  const [previewLocale, setPreviewLocale] = useState<"id" | "en">(
    (localeSettings.defaultLocale as "id" | "en") ?? "id",
  );
  const urlLocale = routeLocale(route);
  useEffect(() => {
    if (urlLocale !== null) setPreviewLocale(urlLocale);
  }, [urlLocale]);
  const locale = urlLocale ?? previewLocale;
  const base = useThemeContext(locale);
  const [disabled, setDisabled] = useState<Set<TemplateName>>(new Set());
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [menu, setMenu] = useState(false);
  const available = useMemo(() => new Set(ALL.filter((t) => !disabled.has(t))), [disabled]);
  const result = routePublic(route, articles, settings.maintenanceMode);
  const navigation = base.site.navigation.map((n) => ({ ...n, active: route.path.startsWith(n.url) }));
  const { html, resolved, chain } = renderView(
    result.view,
    { ...base, site: { ...base.site, navigation }, seo: result.seo, ...result.data },
    available,
  );

  return (
    <div className="flex h-screen flex-col bg-slate-100 dark:bg-slate-950">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-4 py-2 text-xs dark:border-slate-800 dark:bg-slate-900">
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <LuEye className="text-brand-600" /> Public theme preview
        </span>
        <span className="text-slate-400">|</span>
        <span>
          Theme <b>{settings.activeTheme}</b>
        </span>
        <div className="relative">
          <button
            type="button"
            onClick={() => setMenu(!menu)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 font-mono dark:border-slate-700"
          >
            {result.view}.hbs <LuChevronDown />
          </button>
          {menu && (
            <div className="absolute left-0 top-8 z-20 w-72 rounded-lg border border-slate-200 bg-white p-1 shadow-xl dark:border-slate-700 dark:bg-slate-900">
              {ALL.map((t) => (
                <Link
                  key={t}
                  to={SAMPLE_ROUTES[t]}
                  onClick={() => setMenu(false)}
                  className="flex items-center justify-between rounded px-2 py-1.5 font-mono hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t}.hbs{" "}
                  <span className="font-sans text-[10px] text-slate-500">
                    {OPTIONAL_TEMPLATES.includes(t) ? "optional" : "required"}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
        <span className="font-mono text-slate-500">
          {chain.map((c, i) => (
            <span
              key={c}
              className={cx(
                c === resolved
                  ? "font-semibold text-emerald-600"
                  : !available.has(c)
                    ? "text-slate-400 line-through"
                    : "",
              )}
            >
              {i > 0 && " → "}
              {c}.hbs
            </span>
          ))}
        </span>
        <span
          className={cx(
            "rounded px-1.5 py-0.5 font-mono",
            result.status >= 400 ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800",
          )}
        >
          HTTP {result.status}
        </span>
        <fieldset className="flex items-center gap-1 border-0 p-0 m-0">
          <legend className="sr-only">Preview language</legend>
          {(["id", "en"] as const).map((code) => {
            const stripped =
              routeLocale(route) === null
                ? route.path
                : `/${route.path.split("/").filter(Boolean).slice(1).join("/")}` || "/";
            return (
              <button
                key={code}
                type="button"
                onClick={() => {
                  setPreviewLocale(code);
                  navigate(`/${code}${stripped === "/" ? "" : stripped}`);
                }}
                aria-pressed={locale === code}
                className={cx(
                  "inline-flex items-center gap-1 rounded-md border px-2 py-1",
                  locale === code
                    ? "border-brand-600 bg-brand-50 font-semibold text-brand-700"
                    : "border-slate-200 dark:border-slate-700",
                )}
              >
                <span aria-hidden>{localeFlag(code)}</span>
                {code}
              </button>
            );
          })}
        </fieldset>
        <div className="ml-auto flex items-center gap-3">
          {OPTIONAL_TEMPLATES.includes(result.view) && (
            <Switch
              checked={!disabled.has(result.view)}
              onChange={(on) =>
                setDisabled((d) => {
                  const n = new Set(d);
                  on ? n.delete(result.view) : n.add(result.view);
                  return n;
                })
              }
              label={<span className="text-xs">{result.view}.hbs present</span>}
            />
          )}
          <Segmented
            size="sm"
            value={viewport}
            onChange={setViewport}
            options={[
              { value: "desktop", label: <LuMonitor /> },
              { value: "mobile", label: <LuSmartphone /> },
            ]}
          />
          <Link to="/portal" className="inline-flex items-center gap-1 text-brand-600 hover:underline">
            <LuUser /> Portal
          </Link>
          <Link
            to={`/${settings.panelSlug}`}
            className="inline-flex items-center gap-1 text-brand-600 hover:underline"
          >
            <LuLayoutDashboard /> Dashboard
          </Link>
        </div>
      </div>
      <div className="flex flex-1 justify-center overflow-hidden">
        <ThemeFrame
          html={html}
          className={
            viewport === "mobile"
              ? "my-4 h-[calc(100%-2rem)] max-w-[390px] rounded-2xl shadow-2xl ring-1 ring-slate-300"
              : "h-full"
          }
        />
      </div>
    </div>
  );
}
