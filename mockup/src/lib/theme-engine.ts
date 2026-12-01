/**
 * Browser-side preview of the public `.hbs` theme engine. Renders the real
 * templates in `themes/default/` with the same fallback hierarchy and helper
 * names the Phase 1 server will expose.
 */
import Handlebars from "handlebars";
import tpl404 from "../../../themes/default/404.hbs";
import tpl404Search from "../../../themes/default/404-search.hbs";
import tplAgenda from "../../../themes/default/agenda.hbs";
import tplAnnouncement from "../../../themes/default/announcement.hbs";
import tplAnnouncements from "../../../themes/default/announcements.hbs";
import tplArchive from "../../../themes/default/archive.hbs";
import themeCss from "../../../themes/default/assets/css/theme.css" with { type: "text" };
import tplError from "../../../themes/default/error.hbs";
import tplEvent from "../../../themes/default/event.hbs";
import tplEvents from "../../../themes/default/events.hbs";
import tplIndex from "../../../themes/default/index.hbs";
import tplMaintenance from "../../../themes/default/maintenance.hbs";
import tplPage from "../../../themes/default/page.hbs";
import partialFooter from "../../../themes/default/partials/footer.hbs";
import partialHead from "../../../themes/default/partials/head.hbs";
import partialHeader from "../../../themes/default/partials/header.hbs";
import partialPostCard from "../../../themes/default/partials/post-card.hbs";
import tplPost from "../../../themes/default/post.hbs";
import tplSearch from "../../../themes/default/search.hbs";
import tplSingular from "../../../themes/default/singular.hbs";
import themeManifest from "../../../themes/default/theme.json";

export type TemplateName =
  | "index"
  | "singular"
  | "post"
  | "page"
  | "announcement"
  | "archive"
  | "announcements"
  | "search"
  | "404"
  | "404-search"
  | "maintenance"
  | "error"
  | "agenda"
  | "events"
  | "event";

export const TEMPLATE_SOURCES: Record<TemplateName, string> = {
  index: tplIndex,
  singular: tplSingular,
  post: tplPost,
  page: tplPage,
  announcement: tplAnnouncement,
  archive: tplArchive,
  announcements: tplAnnouncements,
  search: tplSearch,
  "404": tpl404,
  "404-search": tpl404Search,
  maintenance: tplMaintenance,
  error: tplError,
  agenda: tplAgenda,
  events: tplEvents,
  event: tplEvent,
};

/** Fallback chains: first existing template wins. Required templates terminate each chain. */
export const TEMPLATE_HIERARCHY: Record<TemplateName, TemplateName[]> = {
  index: ["index"],
  singular: ["singular"],
  post: ["post", "singular"],
  page: ["page", "singular"],
  announcement: ["announcement", "page", "singular"],
  archive: ["archive"],
  announcements: ["announcements", "archive"],
  search: ["search"],
  "404": ["404"],
  "404-search": ["404-search", "404"],
  maintenance: ["maintenance"],
  error: ["error"],
  agenda: ["agenda", "archive"],
  events: ["events", "archive"],
  event: ["event", "singular"],
};

export const REQUIRED_TEMPLATES = themeManifest.templates.required as TemplateName[];
export const OPTIONAL_TEMPLATES = themeManifest.templates.optional as TemplateName[];

/**
 * Resolves which template file renders a view.
 * @param view - logical view name (e.g. `announcement`).
 * @param available - template names present in the active theme.
 * @returns the resolved template and the full chain that was walked.
 * @throws when no template in the chain exists (a required template is missing).
 */
export function resolveTemplate(view: TemplateName, available: ReadonlySet<TemplateName>) {
  const chain = TEMPLATE_HIERARCHY[view];
  const resolved = chain.find((t) => available.has(t));
  if (!resolved) throw new Error(`Theme is missing required template for "${view}" (${chain.join(" → ")})`);
  return { resolved, chain };
}

const cssUrl = URL.createObjectURL(new Blob([themeCss], { type: "text/css" }));
const themeConfig: Record<string, unknown> = Object.fromEntries(
  Object.entries(themeManifest.config).map(([k, v]) => [k, (v as { default: unknown }).default]),
);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Minimal token formatter (`D`, `MMM`, `MMMM`, `YYYY`, `HH:mm`, `ddd`, `dddd`). */
export function formatDateTokens(iso: string | null | undefined, fmt: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  const map: Record<string, string> = {
    YYYY: String(d.getFullYear()),
    MMMM: MONTHS_LONG[d.getMonth()] ?? "",
    MMM: MONTHS[d.getMonth()] ?? "",
    dddd: DAYS_LONG[d.getDay()] ?? "",
    ddd: DAYS[d.getDay()] ?? "",
    HH: String(d.getHours()).padStart(2, "0"),
    mm: String(d.getMinutes()).padStart(2, "0"),
    D: String(d.getDate()),
  };
  return fmt.replace(/YYYY|MMMM|MMM|dddd|ddd|HH|mm|D/g, (t) => map[t] ?? t);
}

const stripHtml = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const hb = Handlebars.create();
hb.registerPartial({
  head: partialHead,
  header: partialHeader,
  footer: partialFooter,
  "post-card": partialPostCard,
});

hb.registerHelper("asset", (path: string) =>
  path === "css/theme.css" ? cssUrl : `/assets/themes/default/${path}`,
);
hb.registerHelper("theme_config", (key: string) => themeConfig[key] ?? "");
hb.registerHelper("lowercase", (s: string) => String(s ?? "").toLowerCase());
hb.registerHelper("date_format", (iso: string, fmt: unknown) =>
  formatDateTokens(iso, typeof fmt === "string" ? fmt : "D MMM YYYY"),
);
hb.registerHelper("reading_time", (html: string) =>
  Math.max(1, Math.round(stripHtml(html ?? "").split(" ").length / 200)),
);
hb.registerHelper("excerpt", (html: string, options: Handlebars.HelperOptions) => {
  const words = Number(options.hash.words ?? 30);
  const parts = stripHtml(html ?? "").split(" ");
  return parts.slice(0, words).join(" ") + (parts.length > words ? "…" : "");
});
hb.registerHelper(
  "pagination",
  function (this: { pagination?: { page: number; pages: number; base: string } }) {
    const p = this.pagination;
    if (!p || p.pages < 2) return "";
    const esc = hb.escapeExpression;
    const links = Array.from({ length: p.pages }, (_, i) =>
      i + 1 === p.page
        ? `<span class="current" aria-current="page">${i + 1}</span>`
        : `<a href="${esc(p.base)}?page=${i + 1}">${i + 1}</a>`,
    ).join("");
    return new hb.SafeString(`<nav class="pagination" aria-label="Pagination">${links}</nav>`);
  },
);
hb.registerHelper("seo_head", function (this: Record<string, unknown>, options: Handlebars.HelperOptions) {
  const root = options.data.root as PreviewContext;
  const esc = hb.escapeExpression;
  const seo = root.seo;
  const canonical = `${root.site.url}${seo.path}`;
  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@type": seo.type,
    name: seo.title,
    url: canonical,
  }).replace(/</g, "\\u003c");
  return new hb.SafeString(
    [
      `<title>${esc(seo.title)}</title>`,
      `<meta name="description" content="${esc(seo.description)}">`,
      `<link rel="canonical" href="${esc(canonical)}">`,
      `<meta property="og:type" content="${seo.type === "Article" ? "article" : "website"}">`,
      `<meta property="og:title" content="${esc(seo.title)}">`,
      `<meta property="og:description" content="${esc(seo.description)}">`,
      `<meta property="og:url" content="${esc(canonical)}">`,
      `<meta name="twitter:card" content="summary_large_image">`,
      `<script type="application/ld+json">${jsonLd}</script>`,
      `<script>(function(){var r=document.documentElement,p=r.dataset.themePolicy,d=r.dataset.themeDefault,t=p==="dark_only"?"dark":p==="light_only"?"light":d;if(t==="system")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";r.dataset.theme=t;})();</script>`,
    ].join("\n  "),
  );
});

const compiled = new Map<TemplateName, Handlebars.TemplateDelegate>();

/** Context shape shared by every public template. */
export interface PreviewContext {
  site: {
    name: string;
    short: string;
    tagline: string;
    url: string;
    lang: string;
    year: number;
    navigation: { label: string; url: string; active: boolean }[];
  };
  theme: { policy: string; default: string };
  seo: { title: string; description: string; path: string; type: string };
  template?: string;
  [key: string]: unknown;
}

/**
 * Renders a view through the hierarchy.
 * @returns HTML, resolved template name, and walked chain.
 */
export function renderView(view: TemplateName, ctx: PreviewContext, available: ReadonlySet<TemplateName>) {
  const { resolved, chain } = resolveTemplate(view, available);
  let fn = compiled.get(resolved);
  if (!fn) {
    fn = hb.compile(TEMPLATE_SOURCES[resolved]);
    compiled.set(resolved, fn);
  }
  return { html: fn({ ...ctx, template: resolved }), resolved, chain };
}
