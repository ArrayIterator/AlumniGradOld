/**
 * Theme engine core shared by the server renderer and the mockup preview: the template
 * fallback hierarchy, the built-in Handlebars helpers and the public template context.
 * Callers supply template sources, so the same logic works with on-disk themes (server)
 * and bundled text imports (browser preview).
 */
import Handlebars from "handlebars";

/** Logical view names a theme can implement. */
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

/** Fallback chains: first existing template wins. Required templates terminate each chain. */
export const TEMPLATE_HIERARCHY: Record<TemplateName, readonly TemplateName[]> = {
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

/** Every template name, in hierarchy declaration order. */
export const TEMPLATE_NAMES = Object.keys(TEMPLATE_HIERARCHY) as TemplateName[];

/** Partials every theme must ship under `partials/`. */
export const THEME_PARTIALS = ["head", "header", "footer", "post-card"] as const;

/** Narrows an arbitrary string to a known template name. */
export const isTemplateName = (name: string): name is TemplateName => Object.hasOwn(TEMPLATE_HIERARCHY, name);

/** A configurable theme option declared in `theme.json`. */
export interface ThemeConfigField {
  type: "color" | "select" | "boolean" | "text";
  default: string | boolean;
  label: string;
  options?: string[];
}

/** Parsed `theme.json` manifest. */
export interface ThemeManifest {
  name: string;
  slug: string;
  version: string;
  author: string;
  engine: "handlebars";
  templates: { required: TemplateName[]; optional: TemplateName[] };
  config: Record<string, ThemeConfigField>;
}

/** Context shape shared by every public template. */
export interface ThemeContext {
  site: {
    name: string;
    short: string;
    tagline: string;
    url: string;
    lang: string;
    year: number;
    navigation: { label: string; url: string; active: boolean }[];
    /** Enabled state per module, so templates can hide links to disabled features. */
    modules: Record<string, boolean>;
  };
  theme: { policy: string; default: string };
  seo: {
    title: string;
    description: string;
    path: string;
    type: string;
    noindex?: boolean;
    canonical?: string;
  };
  /** Per-response CSP nonce applied to inline scripts emitted by `seo_head`. */
  csp_nonce?: string;
  /** Active request locale (i18n). */
  locale?: string;
  /** Locales offered by the switcher with their canonical URLs for hreflang alternates. */
  locales?: { code: string; label: string; url: string }[];
  template?: string;
  [key: string]: unknown;
}

/** English display names for common language tags; falls back to the tag itself. */
export const LOCALE_LABELS: Record<string, string> = {
  en: "English",
  id: "Bahasa Indonesia",
  ar: "العربية",
  de: "Deutsch",
  es: "Español",
  fr: "Français",
  it: "Italiano",
  ja: "日本語",
  ko: "한국어",
  ms: "Bahasa Melayu",
  nl: "Nederlands",
  pt: "Português",
  ru: "Русский",
  zh: "中文",
};

/** Human-readable name of a locale tag for switcher UIs. */
export const localeLabel = (tag: string): string => LOCALE_LABELS[tag] ?? tag;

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

/**
 * Lists the problems that make a theme unusable: required templates or partials that are missing.
 * @returns human-readable problems; empty when the theme is valid.
 */
export function validateTheme(
  manifest: ThemeManifest,
  templates: ReadonlySet<TemplateName>,
  partials: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];
  for (const name of manifest.templates.required)
    if (!templates.has(name)) problems.push(`missing required template ${name}.hbs`);
  for (const name of THEME_PARTIALS)
    if (!partials.has(name)) problems.push(`missing partial partials/${name}.hbs`);
  for (const view of TEMPLATE_NAMES) {
    if (!TEMPLATE_HIERARCHY[view].some((t) => templates.has(t)))
      problems.push(`no template can render "${view}"`);
  }
  return problems;
}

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
const DAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Minimal token formatter (`D`, `MMM`, `MMMM`, `YYYY`, `HH:mm`, `ddd`, `dddd`) in local time. */
export function formatDateTokens(iso: string | null | undefined, fmt: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const month = MONTHS_LONG[d.getMonth()] ?? "";
  const day = DAYS_LONG[d.getDay()] ?? "";
  const map: Record<string, string> = {
    YYYY: String(d.getFullYear()),
    MMMM: month,
    MMM: month.slice(0, 3),
    dddd: day,
    ddd: day.slice(0, 3),
    HH: String(d.getHours()).padStart(2, "0"),
    mm: String(d.getMinutes()).padStart(2, "0"),
    D: String(d.getDate()),
  };
  return fmt.replace(/YYYY|MMMM|MMM|dddd|ddd|HH|mm|D/g, (t) => map[t] ?? t);
}

/** Collapses HTML to plain text for excerpts and reading-time estimates. */
export const stripHtml = (html: string): string =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Inline anti-FOUC script: applies the admin policy / default scheme before first paint. */
export const ANTI_FOUC_SCRIPT =
  '(function(){var r=document.documentElement,p=r.dataset.themePolicy,d=r.dataset.themeDefault,t=p==="dark_only"?"dark":p==="light_only"?"light":d;if(t==="system")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";r.dataset.theme=t;})();';

/** Inputs for {@link createThemeRuntime}. */
export interface ThemeRuntimeOptions {
  /** Template sources keyed by template name; only templates the theme ships. */
  templates: Partial<Record<TemplateName, string>>;
  /** Partial sources keyed by partial name (e.g. `head`). */
  partials: Record<string, string>;
  /** Maps a theme-relative asset path (`css/theme.css`) to a public URL. */
  assetUrl: (path: string) => string;
  /** Effective theme configuration values (manifest defaults merged with admin overrides). */
  config: Record<string, unknown>;
}

/** Result of rendering a view through the hierarchy. */
export interface RenderResult {
  html: string;
  resolved: TemplateName;
  chain: readonly TemplateName[];
}

/** A compiled theme bound to its own Handlebars environment. */
export interface ThemeRuntime {
  /** Template names present in this theme. */
  readonly available: ReadonlySet<TemplateName>;
  /**
   * Renders a view through the fallback hierarchy.
   * @param available - overrides the theme's template set (used by the preview to simulate fallbacks).
   * @throws when the hierarchy cannot be resolved.
   */
  render(view: TemplateName, ctx: ThemeContext, available?: ReadonlySet<TemplateName>): RenderResult;
}

/**
 * Compiles a theme into an isolated Handlebars environment with the built-in helpers
 * (`seo_head`, `asset`, `date_format`, `excerpt`, `reading_time`, `pagination`, `theme_config`, `lowercase`).
 * Templates compile lazily and are cached for the lifetime of the runtime.
 */
export function createThemeRuntime(options: ThemeRuntimeOptions): ThemeRuntime {
  const hb = Handlebars.create();
  const esc = hb.escapeExpression;
  hb.registerPartial(options.partials);

  hb.registerHelper("asset", (path: string) => options.assetUrl(String(path)));
  hb.registerHelper("theme_config", (key: string) => options.config[key] ?? "");
  hb.registerHelper("lowercase", (s: unknown) => String(s ?? "").toLowerCase());
  hb.registerHelper("date_format", (iso: string, fmt: unknown) =>
    formatDateTokens(iso, typeof fmt === "string" ? fmt : "D MMM YYYY"),
  );
  hb.registerHelper("reading_time", (html: string) =>
    Math.max(1, Math.round(stripHtml(html ?? "").split(" ").length / 200)),
  );
  hb.registerHelper("excerpt", (html: string, helper: Handlebars.HelperOptions) => {
    const words = Number(helper.hash.words ?? 30);
    const parts = stripHtml(html ?? "").split(" ");
    return parts.slice(0, words).join(" ") + (parts.length > words ? "…" : "");
  });
  hb.registerHelper(
    "pagination",
    function (this: { pagination?: { page: number; pages: number; base: string } }) {
      const p = this.pagination;
      if (!p || p.pages < 2) return "";
      const links = Array.from({ length: p.pages }, (_, i) =>
        i + 1 === p.page
          ? `<span class="current" aria-current="page">${i + 1}</span>`
          : `<a href="${esc(p.base)}?page=${i + 1}">${i + 1}</a>`,
      ).join("");
      return new hb.SafeString(`<nav class="pagination" aria-label="Pagination">${links}</nav>`);
    },
  );
  hb.registerHelper("seo_head", (helper: Handlebars.HelperOptions) => {
    const root = helper.data.root as ThemeContext;
    const seo = root.seo;
    const canonical = seo.canonical ?? `${root.site.url}${seo.path}`;
    const nonce = root.csp_nonce ? ` nonce="${esc(root.csp_nonce)}"` : "";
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
        seo.noindex ? `<meta name="robots" content="noindex">` : "",
        `<link rel="canonical" href="${esc(canonical)}">`,
        `<meta property="og:type" content="${seo.type === "Article" ? "article" : "website"}">`,
        `<meta property="og:title" content="${esc(seo.title)}">`,
        `<meta property="og:description" content="${esc(seo.description)}">`,
        `<meta property="og:url" content="${esc(canonical)}">`,
        `<meta name="twitter:card" content="summary_large_image">`,
        `<script type="application/ld+json"${nonce}>${jsonLd}</script>`,
        `<script${nonce}>${ANTI_FOUC_SCRIPT}</script>`,
      ]
        .filter(Boolean)
        .join("\n  "),
    );
  });

  const available = new Set(Object.keys(options.templates).filter(isTemplateName));
  const compiled = new Map<TemplateName, Handlebars.TemplateDelegate>();

  return {
    available,
    render(view, ctx, override) {
      const { resolved, chain } = resolveTemplate(view, override ?? available);
      let fn = compiled.get(resolved);
      if (!fn) {
        const source = options.templates[resolved];
        if (source === undefined) throw new Error(`Template "${resolved}" is not part of this theme`);
        fn = hb.compile(source);
        compiled.set(resolved, fn);
      }
      return { html: fn({ ...ctx, template: resolved }), resolved, chain };
    },
  };
}

/** Extracts the default value of every manifest config field. */
export const themeConfigDefaults = (manifest: Pick<ThemeManifest, "config">): Record<string, unknown> =>
  Object.fromEntries(Object.entries(manifest.config).map(([k, v]) => [k, v.default]));
