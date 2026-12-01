import type { ModuleKey } from "./store";

/** Panel navigation entry. `path` is relative to the dynamic panel slug. */
export interface PanelNavItem {
  path: string;
  label: string;
  icon: string;
  group: "Workspace" | "Content" | "Community" | "Operations" | "Commerce" | "System" | "Localization";
  module?: ModuleKey;
  keywords?: string;
}

export const PANEL_NAV: PanelNavItem[] = [
  { path: "", label: "Overview", icon: "home", group: "Workspace", keywords: "dashboard home stats" },
  {
    path: "/analytics",
    label: "Analytics",
    icon: "chart",
    group: "Workspace",
    keywords: "traffic visitors devices",
  },
  {
    path: "/articles",
    label: "Articles",
    icon: "file",
    group: "Content",
    keywords: "posts blog news editor",
  },
  { path: "/pages", label: "Pages", icon: "pages", group: "Content", keywords: "static landing" },
  {
    path: "/announcements",
    label: "Announcements",
    icon: "megaphone",
    group: "Content",
    keywords: "notice targeted cohort",
  },
  {
    path: "/media",
    label: "Media library",
    icon: "image",
    group: "Content",
    keywords: "uploads files images attachments",
  },
  {
    path: "/newsletter",
    label: "Newsletter",
    icon: "mail",
    group: "Content",
    keywords: "email campaign digest",
  },
  {
    path: "/users",
    label: "Users & alumni",
    icon: "users",
    group: "Community",
    keywords: "staff alumni directory roles",
  },
  {
    path: "/members",
    label: "External members",
    icon: "user",
    group: "Community",
    keywords: "portal accounts",
  },
  {
    path: "/forum",
    label: "Forum",
    icon: "forum",
    group: "Community",
    module: "forum",
    keywords: "threads moderation",
  },
  {
    path: "/careers",
    label: "Careers & mentoring",
    icon: "briefcase",
    group: "Community",
    module: "careers",
    keywords: "jobs mentors businesses",
  },
  {
    path: "/agenda",
    label: "Agenda",
    icon: "calendar",
    group: "Operations",
    module: "agenda",
    keywords: "academic institutional calendar ics",
  },
  {
    path: "/events",
    label: "Events",
    icon: "ticket",
    group: "Operations",
    module: "events",
    keywords: "registration capacity",
  },
  {
    path: "/scanner",
    label: "QR check-in",
    icon: "scan",
    group: "Operations",
    module: "events",
    keywords: "scanner camera verify ticket",
  },
  {
    path: "/certificates",
    label: "Certificates & IDs",
    icon: "award",
    group: "Operations",
    module: "certificates",
    keywords: "certificate template digital id card",
  },
  {
    path: "/support",
    label: "Support desk",
    icon: "lifebuoy",
    group: "Operations",
    module: "support",
    keywords: "tickets helpdesk sla",
  },
  {
    path: "/commerce",
    label: "Commerce",
    icon: "cart",
    group: "Commerce",
    module: "commerce",
    keywords: "products orders invoices payments",
  },
  {
    path: "/campaigns",
    label: "Campaigns & giving",
    icon: "heart",
    group: "Commerce",
    module: "campaigns",
    keywords: "donation endowment scholarship",
  },
  {
    path: "/themes",
    label: "Themes",
    icon: "palette",
    group: "System",
    keywords: "handlebars hbs appearance",
  },
  {
    path: "/translations",
    label: "Translations",
    icon: "languages",
    group: "Localization",
    keywords: "locale translation gettext scan theme strings json po",
  },
  {
    path: "/timezone",
    label: "Timezone & ISO",
    icon: "clock",
    group: "Localization",
    keywords: "timezone locale iso 8601 iana routing",
  },
  {
    path: "/ai",
    label: "AI & MCP",
    icon: "bot",
    group: "System",
    module: "ai-mcp",
    keywords: "oauth clients declarations rules tools",
  },
  {
    path: "/logs",
    label: "Logs",
    icon: "logs",
    group: "System",
    keywords: "audit access system observability",
  },
  { path: "/modules", label: "Modules", icon: "blocks", group: "System", keywords: "toggle features" },
  { path: "/roles", label: "Roles & permissions", icon: "shield", group: "System", keywords: "rbac grants" },
  {
    path: "/settings",
    label: "Settings",
    icon: "settings",
    group: "System",
    keywords: "site url panel slug registration security geoip email locale timezone i18n",
  },
];
