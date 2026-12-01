import type { ReactNode } from "react";
import {
  LuAward,
  LuCalendarDays,
  LuGraduationCap,
  LuHouse,
  LuLifeBuoy,
  LuLogOut,
  LuReceipt,
  LuTicket,
  LuUserCog,
} from "react-icons/lu";
import { Avatar, cx } from "../components/ui";
import { currentMember } from "../lib/fixtures";
import { Link, type Route } from "../lib/router";
import { type ModuleKey, useStore } from "../lib/store";
import { SchemeToggle } from "./SchemeToggle";

const NAV: { to: string; label: string; icon: ReactNode; module?: ModuleKey }[] = [
  { to: "/portal", label: "Overview", icon: <LuHouse /> },
  { to: "/portal/events", label: "Events", icon: <LuCalendarDays />, module: "events" },
  { to: "/portal/tickets", label: "Ticket wallet", icon: <LuTicket />, module: "events" },
  { to: "/portal/certificates", label: "Certificates", icon: <LuAward />, module: "certificates" },
  { to: "/portal/support", label: "Support", icon: <LuLifeBuoy />, module: "support" },
  { to: "/portal/orders", label: "Orders & invoices", icon: <LuReceipt />, module: "commerce" },
  { to: "/portal/account", label: "Account & security", icon: <LuUserCog /> },
];

/** External member portal chrome (separate session scope from the internal panel). */
export function PortalLayout({ route, children }: { route: Route; children: ReactNode }) {
  const modules = useStore((s) => s.modules);
  const nav = NAV.filter((n) => !n.module || modules[n.module]);
  const active = (to: string) => (to === "/portal" ? route.path === to : route.path.startsWith(to));
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4">
          <Link to="/" className="flex items-center gap-2 font-semibold">
            <LuGraduationCap className="text-brand-600" size={22} /> NIT Alumni{" "}
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium uppercase text-slate-500 dark:bg-slate-800">
              Member portal
            </span>
          </Link>
          <div className="ml-auto flex items-center gap-2">
            <SchemeToggle />
            <Avatar name={currentMember.name} size={30} />
            <span className="hidden text-sm sm:inline">{currentMember.name}</span>
            <Link
              to="/portal/login"
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Sign out"
            >
              <LuLogOut />
            </Link>
          </div>
        </div>
        <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4">
          {nav.map((n) => (
            <Link
              key={n.to}
              to={n.to}
              className={cx(
                "flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm",
                active(n.to)
                  ? "border-brand-600 font-medium text-brand-700 dark:text-brand-300"
                  : "border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white",
              )}
            >
              {n.icon} {n.label}
            </Link>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </div>
  );
}
