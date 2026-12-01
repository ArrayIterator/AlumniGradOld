import { useEffect, useMemo, useState } from "react";
import { LuArrowRight, LuFileText, LuSearch, LuTicket, LuUser } from "react-icons/lu";
import { Modal } from "../components/ui";
import { events, members, users } from "../lib/fixtures";
import { PANEL_NAV } from "../lib/panel-nav";
import { navigate } from "../lib/router";
import { useStore } from "../lib/store";

interface Hit {
  id: string;
  group: string;
  label: string;
  hint: string;
  to: string;
}

/** Global `Cmd/Ctrl+K` smart search across navigation and records (mirrors `search.global`). */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const slug = useStore((s) => s.settings.panelSlug);
  const modules = useStore((s) => s.modules);
  const articles = useStore((s) => s.articles);
  const tickets = useStore((s) => s.supportTickets);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("alumnigrad:search", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("alumnigrad:search", onOpen);
    };
  }, []);

  const hits = useMemo<Hit[]>(() => {
    const term = q.trim().toLowerCase();
    const has = (s: string) => !term || s.toLowerCase().includes(term);
    const nav = PANEL_NAV.filter(
      (n) => (!n.module || modules[n.module]) && has(`${n.label} ${n.keywords ?? ""}`),
    ).map((n) => ({
      id: `nav${n.path}`,
      group: "Go to",
      label: n.label,
      hint: `/${slug}${n.path}`,
      to: `/${slug}${n.path}`,
    }));
    if (!term) return nav.slice(0, 8);
    return [
      ...nav,
      ...articles
        .filter((a) => has(a.title))
        .slice(0, 5)
        .map((a) => ({
          id: a.id,
          group: "Content",
          label: a.title,
          hint: `${a.type} · ${a.status}`,
          to: `/${slug}/articles/${a.id}`,
        })),
      ...users
        .filter((u) => has(`${u.name} ${u.email} ${u.company}`))
        .slice(0, 4)
        .map((u) => ({
          id: u.id,
          group: "Users",
          label: u.name,
          hint: `${u.role} · ${u.cohort}`,
          to: `/${slug}/users/${u.id}`,
        })),
      ...members
        .filter((m) => has(`${m.name} ${m.email}`))
        .slice(0, 3)
        .map((m) => ({
          id: m.id,
          group: "Members",
          label: m.name,
          hint: m.organization,
          to: `/${slug}/members?q=${encodeURIComponent(m.name)}`,
        })),
      ...events
        .filter((e) => has(e.title))
        .map((e) => ({
          id: e.id,
          group: "Events",
          label: e.title,
          hint: e.venue,
          to: `/${slug}/events/${e.id}`,
        })),
      ...tickets
        .filter((t) => has(`${t.number} ${t.subject}`))
        .slice(0, 4)
        .map((t) => ({
          id: t.id,
          group: "Support",
          label: `${t.number} ${t.subject}`,
          hint: t.status,
          to: `/${slug}/support/${t.id}`,
        })),
    ];
  }, [q, slug, modules, articles, tickets]);

  const go = (h: Hit | undefined) => {
    if (!h) return;
    setOpen(false);
    setQ("");
    navigate(h.to);
  };
  const icon = (g: string) =>
    g === "Users" || g === "Members" ? (
      <LuUser />
    ) : g === "Events" ? (
      <LuTicket />
    ) : g === "Go to" ? (
      <LuArrowRight />
    ) : (
      <LuFileText />
    );

  return (
    <Modal open={open} onClose={() => setOpen(false)} title="Search everything" size="lg">
      <div className="-mt-2 space-y-3">
        <label className="flex items-center gap-2 rounded-lg border border-slate-300 px-3 dark:border-slate-700">
          <LuSearch className="text-slate-400" />
          <input
            autoFocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIdx((i) => Math.min(i + 1, hits.length - 1));
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setIdx((i) => Math.max(i - 1, 0));
              }
              if (e.key === "Enter") go(hits[idx]);
            }}
            placeholder="Pages, articles, alumni, events, tickets…"
            className="h-11 flex-1 bg-transparent text-sm outline-none"
          />
          <kbd className="rounded border border-slate-300 px-1.5 text-[10px] text-slate-500 dark:border-slate-700">
            ESC
          </kbd>
        </label>
        <ul className="max-h-80 overflow-y-auto">
          {hits.length === 0 && (
            <li className="p-6 text-center text-sm text-slate-500">No results for “{q}”.</li>
          )}
          {hits.map((h, i) => (
            <li key={h.id}>
              <button
                type="button"
                onMouseEnter={() => setIdx(i)}
                onClick={() => go(h)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm ${i === idx ? "bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-200" : ""}`}
              >
                <span className="text-slate-400">{icon(h.group)}</span>
                <span className="flex-1 truncate">{h.label}</span>
                <span className="text-xs text-slate-500">
                  {h.group} · {h.hint}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
