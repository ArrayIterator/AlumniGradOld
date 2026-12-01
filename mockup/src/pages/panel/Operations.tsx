import { useState } from "react";
import {
  LuCalendarPlus,
  LuCamera,
  LuCircleCheck,
  LuCircleX,
  LuDownload,
  LuIdCard,
  LuPlus,
  LuSend,
  LuUserCheck,
} from "react-icons/lu";
import { CategoryBadge } from "../../components/shared";
import {
  Avatar,
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  Field,
  Input,
  MockQr,
  Modal,
  PageHeader,
  Pagination,
  Progress,
  paginate,
  Segmented,
  Select,
  Stat,
  StatusBadge,
  Switch,
  Table,
  Tabs,
  Textarea,
} from "../../components/ui";
import {
  agendas,
  certificates,
  events,
  formatDate,
  formatDateTime,
  formatIDR,
  supportCategories,
  tickets,
  users,
} from "../../lib/fixtures";
import { Link, navigate, type Route } from "../../lib/router";
import { useStore } from "../../lib/store";

/** Institutional agenda with list/month views and `.ics` export. */
export function AgendaPage() {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const [kind, setKind] = useState("all");
  const [view, setView] = useState<"list" | "month">("list");
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const rows = agendas
    .filter((a) => kind === "all" || a.kind === kind)
    .sort((a, b) => a.start.localeCompare(b.start));
  const paged = paginate(rows, page, 5);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Agenda"
        description="Academic, institutional and organizational calendar."
        actions={
          <>
            <Button
              variant="outline"
              icon={<LuDownload />}
              onClick={() => toast("agenda.ics exported (RFC 5545, TZID=Asia/Jakarta)", "info")}
            >
              Export .ics
            </Button>
            <Button icon={<LuCalendarPlus />} onClick={() => setOpen(true)}>
              Add entry
            </Button>
          </>
        }
      />
      <div className="flex flex-wrap justify-between gap-2">
        <Tabs
          value={kind}
          onChange={setKind}
          items={["all", "academic", "institutional", "organizational"].map((k) => ({ id: k, label: k }))}
        />
        <Segmented
          size="sm"
          value={view}
          onChange={setView}
          options={[
            { value: "list", label: "List" },
            { value: "month", label: "Month" },
          ]}
        />
      </div>
      {view === "list" ? (
        <>
          <Table
            rows={paged.items}
            rowKey={(a) => a.id}
            onRowClick={(a) => navigate(`/${slug}/agenda/${a.id}`)}
            columns={[
              { key: "d", header: "When", cell: (a) => formatDateTime(a.start) },
              {
                key: "t",
                header: "Title",
                cell: (a) => (
                  <div>
                    <p className="font-medium">{a.title}</p>
                    {a.recurrence && <p className="text-xs text-slate-500">↻ {a.recurrence}</p>}
                  </div>
                ),
              },
              {
                key: "k",
                header: "Kind",
                cell: (a) => (
                  <Badge
                    tone={a.kind === "academic" ? "sky" : a.kind === "institutional" ? "violet" : "amber"}
                  >
                    {a.kind}
                  </Badge>
                ),
              },
              { key: "l", header: "Location", cell: (a) => a.location },
              { key: "v", header: "Visibility", cell: (a) => <Badge>{a.visibility}</Badge> },
            ]}
          />
          <Pagination page={paged.page} pages={paged.pages} onPage={setPage} />
        </>
      ) : (
        <Card padded={false}>
          <div className="grid grid-cols-7 border-b border-slate-200 text-center text-xs text-slate-500 dark:border-slate-800">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
              <div key={d} className="p-2">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {Array.from({ length: 35 }, (_, i) => {
              const day = i - 1;
              const items = rows.filter(
                (a) => new Date(a.start).getDate() === day && new Date(a.start).getMonth() === 11,
              );
              return (
                <div
                  key={i}
                  className="min-h-20 border-b border-r border-slate-100 p-1 text-xs dark:border-slate-800"
                >
                  {day > 0 && day <= 31 && (
                    <>
                      <span className="text-slate-400">{day}</span>
                      {items.map((a) => (
                        <p
                          key={a.id}
                          className="mt-0.5 truncate rounded bg-brand-50 px-1 text-brand-700 dark:bg-brand-950 dark:text-brand-200"
                        >
                          {a.title}
                        </p>
                      ))}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New agenda entry"
        footer={
          <Button
            onClick={() => {
              setOpen(false);
              toast("Agenda entry saved · RPC agenda.save");
            }}
          >
            Save
          </Button>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="Title" className="col-span-2">
            <Input />
          </Field>
          <Field label="Kind">
            <Select>
              <option>academic</option>
              <option>institutional</option>
              <option>organizational</option>
            </Select>
          </Field>
          <Field label="Visibility">
            <Select>
              <option>public</option>
              <option>alumni</option>
              <option>members</option>
            </Select>
          </Field>
          <Field label="Start">
            <Input type="datetime-local" />
          </Field>
          <Field label="End">
            <Input type="datetime-local" />
          </Field>
          <Field label="Recurrence (RRULE)" className="col-span-2">
            <Input placeholder="FREQ=MONTHLY;BYDAY=2TU" />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

/** Agenda entry detail with recurrence and visibility. */
export function AgendaDetail({ id }: { id: string }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const a = agendas.find((x) => x.id === id);
  if (!a) return <EmptyState icon={<LuCalendarPlus />} title="Agenda entry not found" />;
  return (
    <div className="space-y-4">
      <PageHeader
        title={a.title}
        description={`${formatDateTime(a.start)} – ${formatDateTime(a.end)} · ${a.location}`}
        actions={
          <Button
            icon={<LuDownload />}
            onClick={() => toast("agenda.ics exported (RFC 5545, TZID=Asia/Jakarta)", "info")}
          >
            Export .ics
          </Button>
        }
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Card title="Kind">
          <Badge tone={a.kind === "academic" ? "sky" : a.kind === "institutional" ? "violet" : "amber"}>
            {a.kind}
          </Badge>
        </Card>
        <Card title="Visibility">
          <Badge>{a.visibility}</Badge>
        </Card>
        <Card title="Recurrence">
          <p className="text-sm">{a.recurrence ?? "One-off"}</p>
        </Card>
      </div>
      <Button variant="ghost" onClick={() => navigate(`/${slug}/agenda`)}>
        ← Back to agenda
      </Button>
    </div>
  );
}

/** Events list. */
export function EventsList() {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const [page, setPage] = useState(1);
  const paged = paginate(events, page, 5);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Events"
        actions={
          <>
            <Button variant="outline" icon={<LuCamera />} to={`/${slug}/scanner`}>
              Open scanner
            </Button>
            <Button icon={<LuPlus />} onClick={() => toast("Event draft created", "info")}>
              New event
            </Button>
          </>
        }
      />
      <Table
        rows={paged.items}
        rowKey={(e) => e.id}
        onRowClick={(e) => navigate(`/${slug}/events/${e.id}`)}
        columns={[
          {
            key: "t",
            header: "Event",
            cell: (e) => (
              <div className="flex items-center gap-3">
                <img src={e.cover} alt="" className="h-10 w-14 rounded object-cover" />
                <div>
                  <p className="font-medium">{e.title}</p>
                  <p className="text-xs text-slate-500">{e.venue}</p>
                </div>
              </div>
            ),
          },
          { key: "d", header: "Date", cell: (e) => formatDateTime(e.start) },
          {
            key: "a",
            header: "Audience",
            cell: (e) => <Badge tone={e.audience === "public" ? "emerald" : "violet"}>{e.audience}</Badge>,
          },
          {
            key: "r",
            header: "Registered",
            cell: (e) => (
              <div className="w-32">
                <p className="text-xs">
                  {e.registered}/{e.capacity}
                </p>
                <Progress value={(e.registered / e.capacity) * 100} />
              </div>
            ),
          },
          { key: "p", header: "Price", cell: (e) => (e.price ? formatIDR(e.price) : "Free") },
          { key: "s", header: "Status", cell: (e) => <StatusBadge status={e.status} /> },
        ]}
      />
      <Pagination page={paged.page} pages={paged.pages} onPage={setPage} />
    </div>
  );
}

/** Event detail: attendees, tickets and settings. */
export function EventDetail({ id }: { id: string }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const [tab, setTab] = useState("attendees");
  const e = events.find((x) => x.id === id);
  if (!e)
    return (
      <EmptyState
        icon={<LuCalendarPlus />}
        title="Event not found"
        action={<Button to={`/${slug}/events`}>Back</Button>}
      />
    );
  const tks = tickets.filter((t) => t.eventId === e.id);
  return (
    <div className="space-y-4">
      <Link to={`/${slug}/events`} className="text-sm text-brand-600">
        ← Events
      </Link>
      <PageHeader
        title={e.title}
        description={`${formatDateTime(e.start)} · ${e.venue}`}
        actions={
          <>
            <Button variant="outline" to={`/events/${e.slug}`}>
              View public page
            </Button>
            <Button icon={<LuCamera />} to={`/${slug}/scanner?event=${e.id}`}>
              Check-in
            </Button>
          </>
        }
      />
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label="Registered" value={e.registered} />
        <Stat label="Capacity" value={e.capacity} />
        <Stat label="Checked in" value={e.checkedIn} />
        <Stat label="Revenue" value={formatIDR(e.price * e.registered)} />
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { id: "attendees", label: "Tickets", count: tks.length },
          { id: "settings", label: "Settings" },
        ]}
      />
      {tab === "attendees" ? (
        <Table
          rows={tks}
          rowKey={(t) => t.id}
          columns={[
            { key: "c", header: "Code", cell: (t) => <span className="font-mono text-xs">{t.code}</span> },
            {
              key: "h",
              header: "Holder",
              cell: (t) => (
                <span>
                  {t.holder} <Badge>{t.holderType}</Badge>
                </span>
              ),
            },
            { key: "tr", header: "Tier", cell: (t) => t.tier },
            { key: "s", header: "Status", cell: (t) => <StatusBadge status={t.status} /> },
            {
              key: "x",
              header: "",
              cell: (t) => (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={t.status !== "valid"}
                  onClick={() => toast(`Ticket ${t.code} revoked`, "warning")}
                >
                  Revoke
                </Button>
              ),
            },
          ]}
        />
      ) : (
        <Card className="grid gap-3 md:grid-cols-2">
          <Field label="Title">
            <Input defaultValue={e.title} />
          </Field>
          <Field label="Capacity">
            <Input type="number" defaultValue={e.capacity} />
          </Field>
          <Field label="Venue address" hint="Geocoded via active provider on save.">
            <Input defaultValue={e.address} />
          </Field>
          <Field label="Coordinates">
            <Input defaultValue={`${e.lat}, ${e.lng}`} readOnly />
          </Field>
          <Switch
            checked={e.audience === "public"}
            onChange={() => toast("Audience updated", "info")}
            label="Open to external members"
          />
          <Switch
            checked
            onChange={() => toast("Certificates will be issued on check-in", "info")}
            label="Auto-issue certificate on check-in"
          />
          <Button
            className="md:col-span-2 md:justify-self-start"
            onClick={() => toast("Event saved · RPC event.save")}
          >
            Save
          </Button>
        </Card>
      )}
    </div>
  );
}

/** QR check-in scanner (camera simulated; verifies HMAC signature + status). */
export function Scanner({ route }: { route: Route }) {
  const [eventId, setEventId] = useState(route.query.get("event") ?? "evt_1");
  const [code, setCode] = useState("");
  const [result, setResult] = useState<{ ok: boolean; title: string; detail: string } | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const verify = (c: string) => {
    const t = tickets.find((x) => x.code === c.trim());
    const r = !t
      ? { ok: false, title: "Invalid signature", detail: "HMAC mismatch — code not issued by this server." }
      : t.eventId !== eventId
        ? {
            ok: false,
            title: "Wrong event",
            detail: `Ticket belongs to ${events.find((e) => e.id === t.eventId)?.title}.`,
          }
        : t.status === "revoked"
          ? { ok: false, title: "Revoked", detail: "This ticket was revoked." }
          : t.status === "checked_in"
            ? { ok: false, title: "Already checked in", detail: `${t.holder} was admitted earlier.` }
            : { ok: true, title: "Admitted", detail: `${t.holder} · ${t.tier}` };
    setResult(r);
    setLog((l) =>
      [`${new Date().toLocaleTimeString()} ${r.ok ? "✓" : "✗"} ${c} — ${r.title}`, ...l].slice(0, 8),
    );
  };
  const sample = tickets.filter((t) => t.eventId === eventId);
  return (
    <div className="space-y-4">
      <PageHeader
        title="QR check-in"
        description="Offline-capable: signatures verify locally; results sync via event.checkin."
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3">
          <Field label="Event">
            <Select value={eventId} onChange={(e) => setEventId(e.target.value)}>
              {events.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title}
                </option>
              ))}
            </Select>
          </Field>
          <div className="relative flex aspect-video items-center justify-center rounded-xl bg-slate-900 text-slate-400">
            <div className="h-40 w-40 rounded-xl border-2 border-dashed border-emerald-400" />
            <span className="absolute bottom-2 text-xs">Camera preview (simulated)</span>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              verify(code);
              setCode("");
            }}
            className="flex gap-2"
          >
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Or type ticket code…"
              className="font-mono"
            />
            <Button type="submit">Verify</Button>
          </form>
          <div className="flex flex-wrap gap-1">
            {sample.slice(0, 4).map((t) => (
              <button
                type="button"
                key={t.id}
                onClick={() => verify(t.code)}
                className="rounded bg-slate-100 px-2 py-1 font-mono text-[11px] dark:bg-slate-800"
              >
                {t.code}
              </button>
            ))}
            <button
              type="button"
              onClick={() => verify("AG-XX-FORGED")}
              className="rounded bg-rose-50 px-2 py-1 font-mono text-[11px] text-rose-700"
            >
              forged
            </button>
          </div>
        </Card>
        <div className="space-y-4">
          {result ? (
            <Callout
              tone={result.ok ? "success" : "danger"}
              title={
                <span className="flex items-center gap-2">
                  {result.ok ? <LuCircleCheck /> : <LuCircleX />}
                  {result.title}
                </span>
              }
            >
              {result.detail}
            </Callout>
          ) : (
            <Callout tone="info">Scan a ticket to see the verification result.</Callout>
          )}
          <Card title="Recent scans">
            <ul className="space-y-1 font-mono text-xs">
              {log.length ? (
                log.map((l) => <li key={l}>{l}</li>)
              ) : (
                <li className="text-slate-500">No scans yet.</li>
              )}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Certificates, templates and digital ID cards. */
export function CertificatesPage() {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const [tab, setTab] = useState("issued");
  return (
    <div className="space-y-4">
      <PageHeader
        title="Certificates & digital IDs"
        actions={<Button onClick={() => toast("Bulk issue queued for 187 attendees")}>Bulk issue</Button>}
      />
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { id: "issued", label: "Issued" },
          { id: "templates", label: "Templates" },
          { id: "ids", label: "Digital ID cards" },
        ]}
      />
      {tab === "issued" && (
        <Table
          rows={certificates}
          rowKey={(c) => c.id}
          onRowClick={(c) => navigate(`/${slug}/certificates/${c.id}`)}
          columns={[
            {
              key: "n",
              header: "Number",
              cell: (c) => <span className="font-mono text-xs">{c.certNo}</span>,
            },
            { key: "p", header: "Participant", cell: (c) => c.participant },
            { key: "e", header: "Event", cell: (c) => c.eventTitle },
            { key: "d", header: "Issued", cell: (c) => formatDate(c.issuedAt) },
            {
              key: "v",
              header: "",
              cell: (c) => (
                <Button size="sm" variant="ghost" to={`/verify/${encodeURIComponent(c.certNo)}`}>
                  Verify page
                </Button>
              ),
            },
          ]}
        />
      )}
      {tab === "templates" && (
        <div className="grid gap-4 md:grid-cols-3">
          {["Participation A4", "Completion A4", "Speaker Landscape"].map((t) => (
            <Card key={t}>
              <div className="flex aspect-[1.414] flex-col items-center justify-center rounded-lg border-4 border-double border-amber-500 bg-amber-50 p-4 text-center text-slate-800">
                <p className="text-[10px] uppercase tracking-widest">Certificate of</p>
                <p className="font-serif text-lg">{t.split(" ")[0]}</p>
                <p className="mt-2 text-xs">{"{{participant.name}}"}</p>
              </div>
              <p className="mt-2 text-sm font-medium">{t}</p>
            </Card>
          ))}
        </div>
      )}
      {tab === "ids" && (
        <div className="flex flex-wrap gap-4">
          {users.slice(0, 3).map((u) => (
            <div
              key={u.id}
              className="w-72 rounded-2xl bg-gradient-to-br from-brand-600 to-indigo-900 p-4 text-white shadow-lg"
            >
              <div className="flex items-center justify-between text-xs">
                <span>NIT ALUMNI</span>
                <LuIdCard />
              </div>
              <div className="mt-4 flex items-center gap-3">
                <Avatar name={u.name} size={48} />
                <div>
                  <p className="font-semibold">{u.name}</p>
                  <p className="text-xs text-white/70">
                    {u.major} · {u.cohort}
                  </p>
                </div>
              </div>
              <div className="mt-4 flex items-end justify-between">
                <span className="font-mono text-[10px]">{u.id.toUpperCase()}</span>
                <div className="rounded bg-white p-1">
                  <MockQr value={u.id} size={48} />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Certificate detail with verification link and template. */
export function CertificateDetail({ id }: { id: string }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const c = certificates.find((x) => x.id === id);
  if (!c) return <EmptyState icon={<LuIdCard />} title="Certificate not found" />;
  return (
    <div className="space-y-4">
      <PageHeader
        title={c.certNo}
        description={`${c.participant} · ${c.eventTitle} · issued ${formatDate(c.issuedAt)}`}
        actions={<Button to={`/verify/${encodeURIComponent(c.certNo)}`}>Verify page</Button>}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Card title="Template">
          <p className="font-medium">{c.template}</p>
        </Card>
        <Card title="Participant">
          <p className="font-medium">{c.participant}</p>
        </Card>
        <Card title="QR">
          <MockQr value={c.certNo} size={96} />
        </Card>
      </div>
      <Button variant="ghost" onClick={() => navigate(`/${slug}/certificates`)}>
        ← Back to certificates
      </Button>
    </div>
  );
}

/** Support desk queue. */
export function SupportDesk({ route }: { route: Route }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const tickets = useStore((s) => s.supportTickets);
  const status = route.query.get("status") ?? "open";
  const rows = tickets.filter((t) => status === "all" || t.status === status);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Support desk"
        description="Round-robin assignment within category; SLA timers per category."
      />
      <div className="grid gap-3 sm:grid-cols-5">
        {supportCategories.map((c) => (
          <Card key={c.id}>
            <p className="text-sm font-medium">{c.name}</p>
            <p className="text-xs text-slate-500">
              SLA {c.sla}h · {tickets.filter((t) => t.categoryId === c.id && t.status === "open").length} open
            </p>
          </Card>
        ))}
      </div>
      <Tabs
        value={status}
        items={["open", "pending", "on_hold", "resolved", "closed", "all"].map((s) => ({
          id: s,
          label: s.replace("_", " "),
          count: s === "all" ? tickets.length : tickets.filter((t) => t.status === s).length,
          to: `/${slug}/support?status=${s}`,
        }))}
      />
      <Table
        rows={rows}
        rowKey={(t) => t.id}
        onRowClick={(t) => navigate(`/${slug}/support/${t.id}`)}
        columns={[
          { key: "n", header: "#", cell: (t) => <span className="font-mono text-xs">{t.number}</span> },
          {
            key: "s",
            header: "Subject",
            cell: (t) => (
              <div>
                <p className="font-medium">{t.subject}</p>
                <p className="text-xs text-slate-500">
                  {t.requester} · {t.requesterType}
                </p>
              </div>
            ),
          },
          { key: "c", header: "Category", cell: (t) => <CategoryBadge ticket={t} /> },
          { key: "p", header: "Priority", cell: (t) => <StatusBadge status={t.priority} /> },
          { key: "a", header: "Assignee", cell: (t) => t.assignee ?? <Badge tone="amber">unassigned</Badge> },
          { key: "d", header: "SLA due", cell: (t) => formatDateTime(t.slaDueAt) },
        ]}
      />
    </div>
  );
}

/** Support thread with internal notes and assignment. */
export function SupportThreadAdmin({ id }: { id: string }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const t = useStore((s) => s.supportTickets.find((x) => x.id === id));
  const update = useStore((s) => s.updateTicket);
  const toast = useStore((s) => s.toast);
  const [body, setBody] = useState("");
  const [internal, setInternal] = useState(false);
  if (!t)
    return (
      <EmptyState
        icon={<LuSend />}
        title="Ticket not found"
        action={<Button to={`/${slug}/support`}>Back</Button>}
      />
    );
  const send = () => {
    if (!body.trim()) return;
    update(t.id, {
      status: internal ? t.status : "pending",
      messages: [
        ...t.messages,
        {
          id: `m${Date.now()}`,
          author: users[0]?.name ?? "Staff",
          authorType: "staff",
          body,
          at: new Date().toISOString(),
          attachments: [],
          internal,
        },
      ],
    });
    setBody("");
    toast(internal ? "Internal note added" : "Reply sent · RPC support.reply");
  };
  return (
    <div className="space-y-4">
      <Link to={`/${slug}/support`} className="text-sm text-brand-600">
        ← Support desk
      </Link>
      <PageHeader
        title={t.subject}
        description={
          <span className="flex items-center gap-2">
            <span className="font-mono">{t.number}</span>
            <CategoryBadge ticket={t} />
            <StatusBadge status={t.status} />
          </span>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <Card className="space-y-4">
          {t.messages.map((m) => {
            const isInternal = m.internal || m.body.startsWith("Internal:");
            return (
              <div key={m.id} className="flex gap-3">
                <Avatar name={m.author} size={32} />
                <div
                  className={`flex-1 rounded-xl p-3 text-sm ${isInternal ? "border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40" : "bg-slate-50 dark:bg-slate-800/60"}`}
                >
                  <p className="mb-1 text-xs text-slate-500">
                    <b className="text-slate-700 dark:text-slate-200">{m.author}</b> · {m.authorType} ·{" "}
                    {formatDateTime(m.at)} {isInternal && <Badge tone="amber">internal</Badge>}
                  </p>
                  {m.body}
                </div>
              </div>
            );
          })}
          <Textarea
            rows={3}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={internal ? "Internal note (not visible to requester)…" : "Reply to requester…"}
          />
          <div className="flex items-center justify-between">
            <Switch checked={internal} onChange={setInternal} label="Internal note" />
            <Button icon={<LuSend />} onClick={send}>
              {internal ? "Add note" : "Send reply"}
            </Button>
          </div>
        </Card>
        <Card title="Details">
          <div className="space-y-3">
            <Field label="Status">
              <Select
                value={t.status}
                onChange={(e) => update(t.id, { status: e.target.value as typeof t.status })}
              >
                {["open", "pending", "on_hold", "resolved", "closed"].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </Select>
            </Field>
            <Field label="Priority">
              <Select
                value={t.priority}
                onChange={(e) => update(t.id, { priority: e.target.value as typeof t.priority })}
              >
                {["low", "normal", "high", "urgent"].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </Select>
            </Field>
            <Field label="Assignee">
              <Select
                value={t.assignee ?? ""}
                onChange={(e) => {
                  update(t.id, { assignee: e.target.value || null });
                  toast("Assignee updated");
                }}
              >
                <option value="">Unassigned</option>
                {users.slice(0, 5).map((u) => (
                  <option key={u.id}>{u.name}</option>
                ))}
              </Select>
            </Field>
            <Button
              variant="outline"
              size="sm"
              icon={<LuUserCheck />}
              onClick={() => {
                update(t.id, { assignee: users[1]?.name ?? null });
                toast("Auto-assigned via round-robin");
              }}
            >
              Auto-assign
            </Button>
            <div className="space-y-1 text-xs text-slate-500">
              {t.eventId && (
                <p>
                  Linked event:{" "}
                  <Link to={`/${slug}/events/${t.eventId}`} className="text-brand-600">
                    {t.eventId}
                  </Link>
                </p>
              )}
              {t.invoiceId && (
                <p>
                  Linked invoice:{" "}
                  <Link to={`/${slug}/commerce/invoices/${t.invoiceId}`} className="text-brand-600">
                    {t.invoiceId}
                  </Link>
                </p>
              )}
              <p>SLA due {formatDateTime(t.slaDueAt)}</p>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
