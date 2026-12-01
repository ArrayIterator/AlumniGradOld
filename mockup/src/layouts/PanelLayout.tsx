import type { ReactNode } from "react";
import type { IconType } from "react-icons";
import {
  LuAward,
  LuBell,
  LuBlocks,
  LuBot,
  LuBriefcase,
  LuCalendarDays,
  LuChartLine,
  LuExternalLink,
  LuFileStack,
  LuFileText,
  LuGraduationCap,
  LuHeartHandshake,
  LuHouse,
  LuImage,
  LuLifeBuoy,
  LuMail,
  LuMegaphone,
  LuMenu,
  LuMessagesSquare,
  LuPalette,
  LuScanLine,
  LuScrollText,
  LuSearch,
  LuSettings,
  LuShieldCheck,
  LuShoppingCart,
  LuTicket,
  LuUser,
  LuUsers,
} from "react-icons/lu";
import { Avatar, cx } from "../components/ui";
import { currentUser } from "../lib/fixtures";
import { PANEL_NAV, type PanelNavItem } from "../lib/panel-nav";
import { Link, type Route } from "../lib/router";
import { useStore } from "../lib/store";
import { CommandPalette } from "./CommandPalette";
import { SchemeToggle } from "./SchemeToggle";

const ICONS: Record<string, IconType> = {
  home: LuHouse,
  chart: LuChartLine,
  file: LuFileText,
  pages: LuFileStack,
  megaphone: LuMegaphone,
  image: LuImage,
  mail: LuMail,
  users: LuUsers,
  user: LuUser,
  forum: LuMessagesSquare,
  briefcase: LuBriefcase,
  calendar: LuCalendarDays,
  ticket: LuTicket,
  scan: LuScanLine,
  award: LuAward,
  lifebuoy: LuLifeBuoy,
  cart: LuShoppingCart,
  heart: LuHeartHandshake,
  palette: LuPalette,
  bot: LuBot,
  logs: LuScrollText,
  blocks: LuBlocks,
  shield: LuShieldCheck,
  settings: LuSettings,
};

/** Internal panel chrome mounted at the dynamic panel slug. */
export function PanelLayout({ route, children }: { route: Route; children: ReactNode }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const modules = useStore((s) => s.modules);
  const collapsed = useStore((s) => s.sidebarCollapsed);
  const toggle = useStore((s) => s.toggleSidebar);
  const base = `/${slug}`;
  const rel = route.path.slice(base.length);
  const items = PANEL_NAV.filter((n) => !n.module || modules[n.module]);
  const groups = [...new Set(items.map((i) => i.group))];
  const isActive = (n: PanelNavItem) =>
    n.path === "" ? rel === "" : rel === n.path || rel.startsWith(`${n.path}/`);
  const current = items.find(isActive);

  return (
    <div className="flex min-h-screen bg-slate-50 dark:bg-slate-950">
      <aside
        className={cx(
          "sticky top-0 hidden h-screen shrink-0 flex-col border-r border-slate-200 bg-white transition-all md:flex dark:border-slate-800 dark:bg-slate-900",
          collapsed ? "w-16" : "w-60",
        )}
      >
        <div className="flex h-14 items-center gap-2 border-b border-slate-200 px-4 dark:border-slate-800">
          <LuGraduationCap className="shrink-0 text-brand-600" size={24} />
          {!collapsed && <span className="font-semibold">AlumniGrad</span>}
        </div>
        <nav className="flex-1 space-y-4 overflow-y-auto p-2">
          {groups.map((g) => (
            <div key={g}>
              {!collapsed && (
                <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  {g}
                </p>
              )}
              {items
                .filter((i) => i.group === g)
                .map((n) => {
                  const Icon = ICONS[n.icon] ?? LuHouse;
                  return (
                    <Link
                      key={n.path}
                      to={`${base}${n.path}`}
                      title={n.label}
                      className={cx(
                        "flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm",
                        isActive(n)
                          ? "bg-brand-50 font-medium text-brand-700 dark:bg-brand-950 dark:text-brand-200"
                          : "text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800",
                      )}
                    >
                      <Icon className="shrink-0" size={17} /> {!collapsed && n.label}
                    </Link>
                  );
                })}
            </div>
          ))}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
          <button
            type="button"
            onClick={toggle}
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Toggle sidebar"
          >
            <LuMenu />
          </button>
          <nav className="hidden text-sm text-slate-500 sm:block">
            <Link to={base} className="hover:text-slate-900 dark:hover:text-white">
              Panel
            </Link>
            {current && current.path !== "" && (
              <>
                {" "}
                /{" "}
                <Link to={`${base}${current.path}`} className="text-slate-900 dark:text-white">
                  {current.label}
                </Link>
              </>
            )}
          </nav>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event("alumnigrad:search"))}
            className="ml-auto flex h-9 w-full max-w-xs items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm text-slate-400 hover:border-slate-300 dark:border-slate-700"
          >
            <LuSearch /> Search…{" "}
            <kbd className="ml-auto rounded border border-slate-200 px-1 text-[10px] dark:border-slate-700">
              ⌘K
            </kbd>
          </button>
          <SchemeToggle />
          <Link
            to="/"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="View site"
          >
            <LuExternalLink />
          </Link>
          <Link
            to={`${base}/logs?tab=audit`}
            className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Notifications"
          >
            <LuBell />
            <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-rose-500" />
          </Link>
          <Link to={`${base}/users/${currentUser.id}`} className="flex items-center gap-2">
            <Avatar name={currentUser.name} size={30} />
          </Link>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 p-4 md:p-6">{children}</main>
      </div>
      <CommandPalette />
    </div>
  );
}
