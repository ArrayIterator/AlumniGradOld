/**
 * Browser-side preview of the public `.hbs` theme engine. Renders the real templates in
 * `themes/default/` through the same shared runtime the server uses.
 */

import coreEn from "../../../locales/en.json";
import coreId from "../../../locales/id.json";
import {
  createThemeRuntime,
  type TemplateName,
  type ThemeContext,
  type ThemeManifest,
  themeConfigDefaults,
} from "../../../src/shared/theme";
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
import tplLanding from "../../../themes/default/landing.hbs";
import themeEn from "../../../themes/default/locales/en.json";
import themeId from "../../../themes/default/locales/id.json";
import tplMaintenance from "../../../themes/default/maintenance.hbs";
import tplPage from "../../../themes/default/page.hbs";
import partialFooter from "../../../themes/default/partials/footer.hbs";
import partialHead from "../../../themes/default/partials/head.hbs";
import partialHeader from "../../../themes/default/partials/header.hbs";
import partialPostCard from "../../../themes/default/partials/post-card.hbs";
import tplPost from "../../../themes/default/post.hbs";
import tplSearch from "../../../themes/default/search.hbs";
import tplSingular from "../../../themes/default/singular.hbs";
import manifestJson from "../../../themes/default/theme.json";

export {
  formatDateTokens,
  resolveTemplate,
  TEMPLATE_HIERARCHY,
  type TemplateName,
} from "../../../src/shared/theme";

/** Template context used by the preview (identical to the server's). */
export type PreviewContext = ThemeContext;

const manifest = manifestJson as ThemeManifest;

export const TEMPLATE_SOURCES: Record<TemplateName, string> = {
  index: tplIndex,
  landing: tplLanding,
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

export const REQUIRED_TEMPLATES = manifest.templates.required;
export const OPTIONAL_TEMPLATES = manifest.templates.optional;

/** Partial sources keyed by partial name — scanned together with the templates. */
export const PARTIAL_SOURCES: Record<string, string> = {
  head: partialHead,
  header: partialHeader,
  footer: partialFooter,
  "post-card": partialPostCard,
};

const cssUrl =
  typeof URL.createObjectURL === "function"
    ? URL.createObjectURL(new Blob([themeCss], { type: "text/css" }))
    : "/assets/themes/default/css/theme.css";

const runtime = createThemeRuntime({
  templates: TEMPLATE_SOURCES,
  partials: PARTIAL_SOURCES,
  assetUrl: (path) => (path === "css/theme.css" ? cssUrl : `/assets/themes/default/${path}`),
  config: themeConfigDefaults(manifest),
  defaultLocale: "id",
  dictionaries: {
    core: { id: coreId as Record<string, string>, en: coreEn as Record<string, string> },
    theme: { id: themeId as Record<string, string>, en: themeEn as Record<string, string> },
  },
});

/**
 * Renders a view through the hierarchy.
 * @param available - template set to resolve against (the preview can hide optional templates).
 * @returns HTML, resolved template name, and walked chain.
 */
export const renderView = (view: TemplateName, ctx: PreviewContext, available: ReadonlySet<TemplateName>) =>
  runtime.render(view, ctx, available);
