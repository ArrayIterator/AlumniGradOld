import { useState } from "react";
import { FaGithub, FaGoogle, FaLinkedin, FaMicrosoft } from "react-icons/fa6";
import {
  LuAward,
  LuCalendarPlus,
  LuDownload,
  LuFingerprint,
  LuLifeBuoy,
  LuPaperclip,
  LuPlus,
  LuQrCode,
  LuReceipt,
  LuSend,
  LuShieldCheck,
  LuTicket,
} from "react-icons/lu";
import { CategoryBadge, InvoiceDocument } from "../../components/shared";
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
  Select,
  Stat,
  StatusBadge,
  Switch,
  Table,
  Textarea,
} from "../../components/ui";
import {
  certificates,
  currentMember,
  type EventItem,
  events,
  formatDate,
  formatDateTime,
  formatIDR,
  invoices,
  memberTickets,
  orders,
  type SupportTicket,
  supportCategories,
} from "../../lib/fixtures";
import { Link, matchPath, navigate, type Route } from "../../lib/router";
import { useStore } from "../../lib/store";

const eventOf = (id: string) => events.find((e) => e.id === id) as EventItem;
const mine = (t: SupportTicket) => t.requester === currentMember.name || t.requesterType === "member";

function Overview() {
  const tickets = useStore((s) => s.supportTickets).filter(mine);
  return (
    <div className="space-y-6">
      <PageHeader
        title={`Welcome back, ${currentMember.name.split(" ")[0]}`}
        description={`${currentMember.organization} · member since ${formatDate(currentMember.createdAt)}`}
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Active tickets"
          value={memberTickets.filter((t) => t.status === "valid").length}
          icon={<LuTicket />}
        />
        <Stat label="Certificates" value={certificates.length} icon={<LuAward />} />
        <Stat
          label="Open support"
          value={tickets.filter((t) => t.status === "open" || t.status === "pending").length}
          icon={<LuLifeBuoy />}
        />
        <Stat
          label="Unpaid invoices"
          value={invoices.filter((i) => i.customer === currentMember.name && i.status !== "paid").length}
          icon={<LuReceipt />}
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="Upcoming events"
          actions={
            <Link to="/portal/events" className="text-sm text-brand-600">
              Browse
            </Link>
          }
        >
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {events
              .filter((e) => e.status === "published")
              .map((e) => (
                <li key={e.id} className="flex items-center justify-between py-2.5 text-sm">
                  <div>
                    <p className="font-medium">{e.title}</p>
                    <p className="text-xs text-slate-500">
                      {formatDateTime(e.start)} · {e.venue}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" to={`/portal/events/${e.slug}`}>
                    View
                  </Button>
                </li>
              ))}
          </ul>
        </Card>
        <Card
          title="Recent support"
          actions={
            <Link to="/portal/support" className="text-sm text-brand-600">
              All tickets
            </Link>
          }
        >
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {tickets.slice(0, 4).map((t) => (
              <li key={t.id}>
                <Link
                  to={`/portal/support/${t.id}`}
                  className="flex items-center justify-between py-2.5 text-sm hover:text-brand-600"
                >
                  <span>
                    <span className="font-mono text-xs text-slate-500">{t.number}</span> {t.subject}
                  </span>
                  <StatusBadge status={t.status} />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

function EventsBrowse() {
  return (
    <div className="space-y-6">
      <PageHeader title="Events" description="Register to receive an HMAC-signed QR ticket in your wallet." />
      <div className="grid gap-4 md:grid-cols-3">
        {events
          .filter((e) => e.status !== "draft")
          .map((e) => (
            <Card key={e.id} padded={false} className="overflow-hidden">
              <img src={e.cover} alt="" className="h-32 w-full object-cover" />
              <div className="space-y-2 p-4">
                <div className="flex gap-1">
                  <Badge tone={e.audience === "public" ? "emerald" : "violet"}>{e.audience}</Badge>
                  <StatusBadge status={e.status} />
                </div>
                <p className="font-semibold">{e.title}</p>
                <p className="text-xs text-slate-500">
                  {formatDateTime(e.start)} · {e.venue}
                </p>
                <Button size="sm" className="w-full" to={`/portal/events/${e.slug}`}>
                  {e.status === "closed" ? "View recap" : e.price ? formatIDR(e.price) : "Free — Register"}
                </Button>
              </div>
            </Card>
          ))}
      </div>
    </div>
  );
}

function EventRegister({ slug }: { slug: string }) {
  const e = events.find((x) => x.slug === slug);
  const toast = useStore((s) => s.toast);
  const [qty, setQty] = useState(1);
  const [done, setDone] = useState(false);
  if (!e)
    return (
      <EmptyState
        icon={<LuTicket />}
        title="Event not found"
        action={<Button to="/portal/events">Back to events</Button>}
      />
    );
  const alumniOnly = e.audience === "alumni";
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <Card padded={false} className="overflow-hidden">
        <img src={e.cover} alt="" className="h-48 w-full object-cover" />
        <div className="space-y-3 p-5">
          <h1 className="text-2xl font-semibold">{e.title}</h1>
          <p className="text-slate-600 dark:text-slate-300">{e.summary}</p>
          <p className="text-sm text-slate-500">
            {formatDateTime(e.start)} · {e.venue}, {e.address}
          </p>
          <div className="flex h-40 items-center justify-center rounded-lg bg-slate-100 text-xs text-slate-500 dark:bg-slate-800">
            Map preview · {e.lat}, {e.lng}
          </div>
        </div>
      </Card>
      <Card title="Registration">
        {alumniOnly ? (
          <Callout tone="warning" title="Alumni-only event">
            External members can't register. Verified alumni sign in via the{" "}
            <Link to={`/login?next=/events/${e.slug}`} className="underline">
              alumni login
            </Link>
            .
          </Callout>
        ) : e.status === "closed" ? (
          <Callout tone="info" title="Registration closed">
            {e.checkedIn} attendees checked in.
          </Callout>
        ) : done ? (
          <div className="space-y-3 text-center">
            <MockQr value={`${e.id}:${currentMember.id}`} size={140} />
            <p className="text-sm">Ticket issued to your wallet.</p>
            <Button className="w-full" to="/portal/tickets">
              Open wallet
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="Tickets">
              <Select value={qty} onChange={(x) => setQty(Number(x.target.value))}>
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="flex justify-between text-sm">
              <span>Total</span>
              <b>{e.price ? formatIDR(e.price * qty) : "Free"}</b>
            </div>
            <p className="text-xs text-slate-500">{e.capacity - e.registered} seats left</p>
            <Button
              className="w-full"
              icon={<LuTicket />}
              onClick={() => {
                setDone(true);
                toast(e.price ? "Order created · invoice issued" : "Registered · ticket signed");
              }}
            >
              {e.price ? "Checkout" : "Register"}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}

function TicketWallet() {
  const [open, setOpen] = useState<string | null>(null);
  const toast = useStore((s) => s.toast);
  const ticket = memberTickets.find((t) => t.id === open);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Ticket wallet"
        description="Show the QR at the venue. Codes are HMAC-signed and verified offline by scanners."
      />
      <div className="grid gap-4 md:grid-cols-3">
        {memberTickets.map((t) => {
          const e = eventOf(t.eventId);
          return (
            <Card key={t.id} className="space-y-3">
              <div className="flex items-start justify-between">
                <div>
                  <p className="font-semibold">{e.title}</p>
                  <p className="text-xs text-slate-500">{formatDateTime(e.start)}</p>
                </div>
                <StatusBadge status={t.status} />
              </div>
              <p className="font-mono text-xs">
                {t.code} · {t.tier}
              </p>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  icon={<LuQrCode />}
                  onClick={() => setOpen(t.id)}
                  disabled={t.status === "revoked"}
                >
                  Show QR
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  icon={<LuCalendarPlus />}
                  onClick={() => toast(`${e.slug}.ics downloaded`, "info")}
                >
                  Add to calendar
                </Button>
              </div>
            </Card>
          );
        })}
      </div>
      <Modal
        open={!!ticket}
        onClose={() => setOpen(null)}
        title={ticket ? eventOf(ticket.eventId).title : ""}
        description="Brightness up for faster scanning."
      >
        {ticket && (
          <div className="space-y-3 text-center">
            <MockQr value={`${ticket.code}.${ticket.signature}`} size={220} />
            <p className="font-mono text-sm">{ticket.code}</p>
            <p className="break-all font-mono text-[10px] text-slate-500">sig: {ticket.signature}</p>
          </div>
        )}
      </Modal>
    </div>
  );
}

function Certificates() {
  const toast = useStore((s) => s.toast);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Certificates"
        description="Downloads use expiring signed URLs. Anyone can verify a certificate number publicly."
      />
      <Table
        rows={certificates}
        rowKey={(c) => c.id}
        columns={[
          {
            key: "no",
            header: "Certificate",
            cell: (c) => <span className="font-mono text-xs">{c.certNo}</span>,
          },
          { key: "ev", header: "Event", cell: (c) => c.eventTitle },
          { key: "tpl", header: "Template", cell: (c) => c.template },
          { key: "at", header: "Issued", cell: (c) => formatDate(c.issuedAt) },
          {
            key: "a",
            header: "",
            cell: (c) => (
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" to={`/verify/${encodeURIComponent(c.certNo)}`}>
                  Verify
                </Button>
                <Button
                  size="sm"
                  icon={<LuDownload />}
                  onClick={() => toast(`Downloading certificate ${c.certNo} (signed, 5 min)`, "info")}
                >
                  PDF
                </Button>
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}

function SupportList() {
  const tickets = useStore((s) => s.supportTickets).filter(mine);
  const [open, setOpen] = useState(false);
  const toast = useStore((s) => s.toast);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Support"
        description="Tickets are routed by category SLA."
        actions={
          <Button icon={<LuPlus />} onClick={() => setOpen(true)}>
            New ticket
          </Button>
        }
      />
      <Table
        rows={tickets}
        rowKey={(t) => t.id}
        onRowClick={(t) => navigate(`/portal/support/${t.id}`)}
        columns={[
          { key: "n", header: "#", cell: (t) => <span className="font-mono text-xs">{t.number}</span> },
          { key: "s", header: "Subject", cell: (t) => t.subject },
          { key: "c", header: "Category", cell: (t) => <CategoryBadge ticket={t} /> },
          { key: "st", header: "Status", cell: (t) => <StatusBadge status={t.status} /> },
          { key: "u", header: "Updated", cell: (t) => formatDateTime(t.createdAt) },
        ]}
      />
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New support ticket"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button form="new-ticket" type="submit" icon={<LuSend />}>
              Submit
            </Button>
          </>
        }
      >
        <form
          id="new-ticket"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            setOpen(false);
            toast("Ticket SUP-1049 created · auto-assigned via round-robin");
          }}
        >
          <Field label="Category">
            <Select>
              {supportCategories.map((c) => (
                <option key={c.id}>
                  {c.name} (SLA {c.sla}h)
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Related to">
            <Select>
              <option>Nothing specific</option>
              <option>Event: Homecoming 2026</option>
              <option>Invoice: INV/2026/12/00001</option>
            </Select>
          </Field>
          <Field label="Subject">
            <Input required />
          </Field>
          <Field label="Message">
            <Textarea rows={4} required />
          </Field>
          <Button
            variant="outline"
            size="sm"
            icon={<LuPaperclip />}
            onClick={() => toast("File picker opened (mock)", "info")}
          >
            Attach file
          </Button>
        </form>
      </Modal>
    </div>
  );
}

function SupportThread({ id }: { id: string }) {
  const t = useStore((s) => s.supportTickets).find((x) => x.id === id);
  const update = useStore((s) => s.updateTicket);
  const [reply, setReply] = useState("");
  if (!t)
    return (
      <EmptyState
        icon={<LuLifeBuoy />}
        title="Ticket not found"
        action={<Button to="/portal/support">Back</Button>}
      />
    );
  const visible = t.messages.filter((m) => !m.internal && !m.body.startsWith("Internal:"));
  return (
    <div className="space-y-4">
      <Link to="/portal/support" className="text-sm text-brand-600">
        ← All tickets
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
      <Card className="space-y-4">
        {visible.map((m) => (
          <div key={m.id} className="flex gap-3">
            <Avatar name={m.author} size={32} />
            <div className="flex-1 rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800/60">
              <p className="mb-1 text-xs text-slate-500">
                <b className="text-slate-700 dark:text-slate-200">{m.author}</b> · {m.authorType} ·{" "}
                {formatDateTime(m.at)}
              </p>
              {m.body}
            </div>
          </div>
        ))}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!reply.trim()) return;
            update(t.id, {
              status: "open",
              messages: [
                ...t.messages,
                {
                  id: `m${Date.now()}`,
                  author: currentMember.name,
                  authorType: "member",
                  body: reply,
                  at: new Date().toISOString(),
                  attachments: [],
                },
              ],
            });
            setReply("");
          }}
          className="space-y-2"
        >
          <Textarea
            rows={3}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            placeholder="Write a reply…"
          />
          <div className="flex justify-between">
            <Button variant="ghost" onClick={() => update(t.id, { status: "resolved" })}>
              Mark resolved
            </Button>
            <Button type="submit" icon={<LuSend />}>
              Send reply
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

function Orders() {
  const mineOrders = orders.filter((o) => o.customer === currentMember.name);
  return (
    <div className="space-y-6">
      <PageHeader title="Orders & invoices" />
      <Table
        rows={mineOrders}
        rowKey={(o) => o.id}
        onRowClick={(o) => navigate(`/portal/orders/${o.invoiceId}`)}
        columns={[
          { key: "n", header: "Order", cell: (o) => <span className="font-mono text-xs">{o.number}</span> },
          { key: "i", header: "Items", cell: (o) => o.items },
          { key: "t", header: "Total", cell: (o) => formatIDR(o.total) },
          { key: "s", header: "Status", cell: (o) => <StatusBadge status={o.status} /> },
          { key: "d", header: "Date", cell: (o) => formatDate(o.createdAt) },
        ]}
      />
    </div>
  );
}

function InvoicePage({ id }: { id: string }) {
  const inv = invoices.find((i) => i.id === id);
  const toast = useStore((s) => s.toast);
  if (!inv)
    return (
      <EmptyState
        icon={<LuReceipt />}
        title="Invoice not found"
        action={<Button to="/portal/orders">Back</Button>}
      />
    );
  return (
    <div className="space-y-4">
      <Link to="/portal/orders" className="text-sm text-brand-600">
        ← Orders
      </Link>
      <Card>
        <InvoiceDocument invoice={inv} />
      </Card>
      {inv.status !== "paid" && (
        <Button onClick={() => toast("Redirecting to payment gateway (mock)", "info")}>Pay now</Button>
      )}
    </div>
  );
}

function Account() {
  const toast = useStore((s) => s.toast);
  const [linked, setLinked] = useState<Record<string, boolean>>({
    google: true,
    linkedin: false,
    github: false,
    microsoft: false,
  });
  const providers = [
    ["google", "Google", <FaGoogle key="g" />],
    ["linkedin", "LinkedIn", <FaLinkedin key="l" />],
    ["github", "GitHub", <FaGithub key="h" />],
    ["microsoft", "Microsoft", <FaMicrosoft key="m" />],
  ] as const;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Profile">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            toast("Profile saved");
          }}
        >
          <Field label="Full name">
            <Input defaultValue={currentMember.name} />
          </Field>
          <Field label="Email">
            <Input type="email" defaultValue={currentMember.email} />
          </Field>
          <Field label="Organization">
            <Input defaultValue={currentMember.organization} />
          </Field>
          <Button type="submit">Save</Button>
        </form>
      </Card>
      <Card title="Connected accounts">
        <ul className="space-y-3">
          {providers.map(([id, label, icon]) => (
            <li key={id} className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-2">
                {icon} {label}
              </span>
              <Switch
                checked={!!linked[id]}
                onChange={(v) => {
                  setLinked({ ...linked, [id]: v });
                  toast(v ? `${label} linked` : `${label} unlinked`, "info");
                }}
              />
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Security" className="lg:col-span-2">
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            icon={<LuFingerprint />}
            onClick={() => toast("Passkey registered (mock WebAuthn ceremony)")}
          >
            Add passkey
          </Button>
          <Button
            variant="outline"
            icon={<LuShieldCheck />}
            onClick={() => toast("TOTP enrollment started", "info")}
          >
            Enable 2FA
          </Button>
          <Button variant="outline" onClick={() => navigate("/portal/forgot")}>
            Change password
          </Button>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Member sessions are scoped to <code>/portal</code> and can never reach the internal panel.
        </p>
      </Card>
    </div>
  );
}

/** Routes inside `/portal`. */
export function PortalRoutes({ route }: { route: Route }) {
  const p = route.path;
  if (p === "/portal") return <Overview />;
  if (p === "/portal/events") return <EventsBrowse />;
  if (matchPath("/portal/events/:slug", p))
    return <EventRegister slug={matchPath("/portal/events/:slug", p)?.slug ?? ""} />;
  if (p === "/portal/tickets") return <TicketWallet />;
  if (p === "/portal/certificates") return <Certificates />;
  if (p === "/portal/support") return <SupportList />;
  if (matchPath("/portal/support/:id", p))
    return <SupportThread id={matchPath("/portal/support/:id", p)?.id ?? ""} />;
  if (p === "/portal/orders") return <Orders />;
  if (matchPath("/portal/orders/:id", p))
    return <InvoicePage id={matchPath("/portal/orders/:id", p)?.id ?? ""} />;
  if (p === "/portal/account") return <Account />;
  return (
    <EmptyState
      icon={<LuLifeBuoy />}
      title="Page not found"
      action={<Button to="/portal">Portal home</Button>}
    />
  );
}
