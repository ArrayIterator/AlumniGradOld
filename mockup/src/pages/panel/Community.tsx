import { useState } from "react";
import { LuBan, LuCheck, LuKeyRound, LuMail, LuPin, LuShieldCheck, LuUserPlus } from "react-icons/lu";
import {
  Avatar,
  Badge,
  Button,
  Callout,
  Card,
  ConfirmModal,
  Drawer,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Progress,
  Select,
  StatusBadge,
  Switch,
  Table,
  Tabs,
} from "../../components/ui";
import {
  businesses,
  type ExternalMember,
  formatDate,
  formatDateTime,
  forumCategories,
  forumThreads,
  jobs,
  members,
  mentors,
  resourceActions,
  roleGrants,
  users,
} from "../../lib/fixtures";
import { navigate, type Route } from "../../lib/router";
import { useStore } from "../../lib/store";

/** Internal users & verified alumni directory. */
export function UsersList({ route }: { route: Route }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const [q, setQ] = useState("");
  const [role, setRole] = useState("all");
  const [invite, setInvite] = useState(route.query.get("invite") === "1");
  const rows = users.filter(
    (u) =>
      (role === "all" || u.role === role) &&
      `${u.name} ${u.email} ${u.company} ${u.major}`.toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <div className="space-y-4">
      <PageHeader
        title="Users & alumni"
        description="Internal accounts: staff, editors and verified alumni. Separate from external members."
        actions={
          <Button icon={<LuUserPlus />} onClick={() => setInvite(true)}>
            Invite
          </Button>
        }
      />
      <div className="flex flex-wrap gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search name, email, company, major…"
          className="h-9 max-w-sm"
        />
        <Select value={role} onChange={(e) => setRole(e.target.value)} className="h-9 w-40">
          <option value="all">All roles</option>
          {Object.keys(roleGrants).map((r) => (
            <option key={r}>{r}</option>
          ))}
        </Select>
      </div>
      <Table
        rows={rows}
        rowKey={(u) => u.id}
        onRowClick={(u) => navigate(`/${slug}/users/${u.id}`)}
        columns={[
          {
            key: "n",
            header: "Name",
            cell: (u) => (
              <div className="flex items-center gap-2">
                <Avatar name={u.name} size={28} />
                <div>
                  <p className="font-medium">
                    {u.name} {u.verified && <LuShieldCheck className="inline text-emerald-600" />}
                  </p>
                  <p className="text-xs text-slate-500">{u.email}</p>
                </div>
              </div>
            ),
          },
          { key: "r", header: "Role", cell: (u) => <Badge tone="brand">{u.role}</Badge> },
          { key: "c", header: "Cohort · Major", cell: (u) => `${u.cohort} · ${u.major}` },
          { key: "w", header: "Company", cell: (u) => `${u.company}, ${u.city}` },
          {
            key: "m",
            header: "MFA",
            cell: (u) => (u.mfa ? <Badge tone="emerald">on</Badge> : <Badge tone="amber">off</Badge>),
          },
          { key: "s", header: "Status", cell: (u) => <StatusBadge status={u.status} /> },
        ]}
      />
      <Modal
        open={invite}
        onClose={() => setInvite(false)}
        title="Invite user"
        footer={
          <>
            <Button variant="ghost" onClick={() => setInvite(false)}>
              Cancel
            </Button>
            <Button
              icon={<LuMail />}
              onClick={() => {
                setInvite(false);
                toast("Invitation sent · expires in 72h");
              }}
            >
              Send invite
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Email">
            <Input type="email" placeholder="name@nit.ac.id" />
          </Field>
          <Field label="Role">
            <Select defaultValue="user">
              {Object.keys(roleGrants).map((r) => (
                <option key={r}>{r}</option>
              ))}
            </Select>
          </Field>
          <Field label="Cohort">
            <Input type="number" defaultValue={2020} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

/** User profile with role, connections, security and status actions. */
export function UserDetail({ id }: { id: string }) {
  const toast = useStore((s) => s.toast);
  const u = users.find((x) => x.id === id);
  const [role, setRole] = useState(u?.role ?? "user");
  const [suspend, setSuspend] = useState(false);
  if (!u) return <EmptyState icon={<LuUserPlus />} title="User not found" />;
  return (
    <div className="space-y-4">
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            <Avatar name={u.name} size={40} />
            {u.name}
          </span>
        }
        description={`${u.email} · last seen ${formatDateTime(u.lastSeen)}`}
        actions={
          <>
            <Button
              variant="outline"
              icon={<LuKeyRound />}
              onClick={() => toast("Password reset link sent", "info")}
            >
              Send reset
            </Button>
            <Button variant="danger" icon={<LuBan />} onClick={() => setSuspend(true)}>
              Suspend
            </Button>
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Profile" className="lg:col-span-2">
          <dl className="grid grid-cols-2 gap-3 text-sm">
            {[
              ["Cohort", u.cohort],
              ["Major", u.major],
              ["Company", u.company],
              ["Location", `${u.city}, ${u.country}`],
              ["Verified alumni", u.verified ? "Yes" : "No"],
              ["Status", u.status],
            ].map(([k, v]) => (
              <div key={String(k)}>
                <dt className="text-xs text-slate-500">{k}</dt>
                <dd>{String(v)}</dd>
              </div>
            ))}
          </dl>
        </Card>
        <Card title="Access">
          <Field label="Role">
            <Select
              value={role}
              onChange={(e) => {
                setRole(e.target.value);
                toast(`Role changed to ${e.target.value} · audit logged`);
              }}
            >
              {Object.keys(roleGrants).map((r) => (
                <option key={r}>{r}</option>
              ))}
            </Select>
          </Field>
          <p className="mt-2 text-xs text-slate-500">{roleGrants[role]?.length ?? 0} grants</p>
          <div className="mt-3 space-y-2">
            <Switch
              checked={u.mfa}
              onChange={() => toast("MFA reset requires the user to re-enroll", "warning")}
              label="MFA enabled"
            />
          </div>
        </Card>
        <Card title="Connected accounts" className="lg:col-span-3">
          <div className="flex flex-wrap gap-2">
            {u.connections.length ? (
              u.connections.map((c) => (
                <Badge key={c} tone="sky">
                  {c}
                </Badge>
              ))
            ) : (
              <span className="text-sm text-slate-500">None</span>
            )}
          </div>
        </Card>
      </div>
      <ConfirmModal
        open={suspend}
        onClose={() => setSuspend(false)}
        danger
        title={`Suspend ${u.name}?`}
        confirmLabel="Suspend"
        onConfirm={() => {
          setSuspend(false);
          toast("User suspended · sessions revoked");
        }}
      >
        All active sessions and API tokens are revoked immediately.
      </ConfirmModal>
    </div>
  );
}

/** External members (portal accounts) with approval queue. */
export function MembersList({ route }: { route: Route }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const [q, setQ] = useState(route.query.get("q") ?? "");
  const [tab, setTab] = useState("all");
  const [sel, setSel] = useState<ExternalMember | null>(null);
  const rows = members.filter(
    (m) =>
      (tab === "all" || m.status === tab) && `${m.name} ${m.email}`.toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <div className="space-y-4">
      <PageHeader
        title="External members"
        description="member_type = external · portal-only session scope."
      />
      <div className="flex flex-wrap items-end justify-between gap-2">
        <Tabs
          value={tab}
          onChange={setTab}
          items={["all", "active", "pending", "suspended"].map((s) => ({
            id: s,
            label: s,
            count: s === "all" ? members.length : members.filter((m) => m.status === s).length,
          }))}
        />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search…" className="h-9 w-60" />
      </div>
      <Table
        rows={rows}
        rowKey={(m) => m.id}
        onRowClick={setSel}
        columns={[
          {
            key: "n",
            header: "Member",
            cell: (m) => (
              <div>
                <p className="font-medium">{m.name}</p>
                <p className="text-xs text-slate-500">{m.email}</p>
              </div>
            ),
          },
          { key: "o", header: "Organization", cell: (m) => m.organization },
          { key: "p", header: "Sign-in", cell: (m) => <Badge>{m.provider}</Badge> },
          { key: "t", header: "Tickets / orders", cell: (m) => `${m.tickets} / ${m.orders}` },
          { key: "s", header: "Status", cell: (m) => <StatusBadge status={m.status} /> },
          { key: "c", header: "Joined", cell: (m) => formatDate(m.createdAt) },
        ]}
      />
      <Drawer
        open={!!sel}
        onClose={() => setSel(null)}
        title={sel?.name ?? ""}
        footer={
          <>
            {sel && (
              <Button variant="outline" to={`/${slug}/members/${sel.id}`}>
                Open detail
              </Button>
            )}
            {sel?.status === "pending" ? (
              <Button
                icon={<LuCheck />}
                onClick={() => {
                  setSel(null);
                  toast("Member approved · welcome email queued");
                }}
              >
                Approve
              </Button>
            ) : (
              <Button
                variant="danger"
                onClick={() => {
                  setSel(null);
                  toast("Member suspended");
                }}
              >
                Suspend
              </Button>
            )}
          </>
        }
      >
        {sel && (
          <dl className="space-y-2 text-sm">
            <dt className="text-xs text-slate-500">Email</dt>
            <dd>{sel.email}</dd>
            <dt className="text-xs text-slate-500">Provider</dt>
            <dd>{sel.provider}</dd>
            <dt className="text-xs text-slate-500">Status</dt>
            <dd>
              <StatusBadge status={sel.status} />
            </dd>
            <Callout tone="info">
              Members can never be granted panel roles. Promote by inviting them as an internal user instead.
            </Callout>
          </dl>
        )}
      </Drawer>
    </div>
  );
}

/** External member detail: profile, portal activity and approval actions. */
export function MemberDetail({ id }: { id: string }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const m = members.find((x) => x.id === id);
  if (!m) return <EmptyState icon={<LuUserPlus />} title="Member not found" />;
  return (
    <div className="space-y-4">
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            <Avatar name={m.name} size={40} />
            {m.name}
          </span>
        }
        description={`${m.email} · member_type = external · portal-only session scope`}
        actions={
          <>
            <Button variant="outline" to="/portal">
              Open portal
            </Button>
            {m.status === "pending" ? (
              <Button icon={<LuCheck />} onClick={() => toast("Member approved · welcome email queued")}>
                Approve
              </Button>
            ) : (
              <Button variant="danger" icon={<LuBan />} onClick={() => toast("Member suspended")}>
                Suspend
              </Button>
            )}
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Profile" className="lg:col-span-2">
          <dl className="grid grid-cols-2 gap-3 text-sm">
            {[
              ["Organization", m.organization],
              ["Sign-in provider", m.provider],
              ["Status", m.status],
              ["Joined", formatDate(m.createdAt)],
            ].map(([k, v]) => (
              <div key={String(k)}>
                <dt className="text-xs text-slate-500">{k}</dt>
                <dd>{String(v)}</dd>
              </div>
            ))}
          </dl>
          <Callout tone="info">
            Members can never be granted panel roles. Promote by inviting them as an internal user instead.
          </Callout>
        </Card>
        <Card title="Portal activity">
          <div className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-500">Tickets</span>
              <b>{m.tickets}</b>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Orders</span>
              <b>{m.orders}</b>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => navigate(`/${slug}/members?q=${encodeURIComponent(m.name)}`)}
          >
            Back to members
          </Button>
        </Card>
      </div>
    </div>
  );
}

/** Forum moderation. */
export function Forum() {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  return (
    <div className="space-y-4">
      <PageHeader title="Forum" description="Categories, threads and moderation queue." />
      <div className="grid gap-3 sm:grid-cols-4">
        {forumCategories.map((c) => (
          <Card key={c.id}>
            <p className="font-medium">{c.name}</p>
            <p className="text-xs text-slate-500">
              {c.threads} threads · {c.posts} posts
            </p>
          </Card>
        ))}
      </div>
      <Table
        rows={forumThreads}
        rowKey={(t) => t.id}
        onRowClick={(t) => navigate(`/${slug}/forum/${t.id}`)}
        columns={[
          {
            key: "t",
            header: "Thread",
            cell: (t) => (
              <span>
                {t.pinned && <LuPin className="mr-1 inline text-brand-600" />}
                {t.title}
              </span>
            ),
          },
          { key: "a", header: "Author", cell: (t) => t.author },
          { key: "r", header: "Replies", cell: (t) => t.replies },
          { key: "l", header: "Last activity", cell: (t) => formatDateTime(t.lastActivity) },
          {
            key: "x",
            header: "",
            cell: (t) => (
              <div className="flex justify-end gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => toast(`${t.pinned ? "Unpinned" : "Pinned"}`, "info")}
                >
                  Pin
                </Button>
                <Button size="sm" variant="ghost" onClick={() => toast("Thread locked", "info")}>
                  Lock
                </Button>
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}

/** Forum thread detail with moderation actions. */
export function ForumThreadDetail({ id }: { id: string }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const t = forumThreads.find((x) => x.id === id);
  if (!t) return <EmptyState icon={<LuPin />} title="Thread not found" />;
  const category = forumCategories.find((c) => c.id === t.category);
  return (
    <div className="space-y-4">
      <PageHeader
        title={t.title}
        description={`${category?.name ?? t.category} · by ${t.author} · last activity ${formatDateTime(t.lastActivity)}`}
        actions={
          <>
            <Button variant="outline" onClick={() => toast(t.pinned ? "Thread unpinned" : "Thread pinned")}>
              {t.pinned ? "Unpin" : "Pin"}
            </Button>
            <Button variant="danger" onClick={() => toast("Thread locked", "warning")}>
              Lock
            </Button>
          </>
        }
      />
      <div className="grid gap-4 sm:grid-cols-4">
        <Card title="Replies">
          <p className="text-2xl font-semibold">{t.replies}</p>
        </Card>
        <Card title="Views">
          <p className="text-2xl font-semibold">{t.views.toLocaleString()}</p>
        </Card>
        <Card title="Category">
          <p className="font-medium">{category?.name ?? t.category}</p>
        </Card>
        <Card title="Author">
          <p className="font-medium">{t.author}</p>
        </Card>
      </div>
      <Button variant="ghost" onClick={() => navigate(`/${slug}/forum`)}>
        ← Back to forum
      </Button>
    </div>
  );
}

/** Career board, mentorship matching and alumni business directory. */
export function Careers() {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const [tab, setTab] = useState("jobs");
  return (
    <div className="space-y-4">
      <PageHeader
        title="Careers & mentoring"
        actions={<Button onClick={() => toast("Job posting form opened (mock)", "info")}>Post a job</Button>}
      />
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { id: "jobs", label: "Job board", count: jobs.length },
          { id: "mentors", label: "Mentorship", count: mentors.length },
          { id: "biz", label: "Business directory", count: businesses.length },
        ]}
      />
      {tab === "jobs" && (
        <Table
          rows={jobs}
          rowKey={(j) => j.id}
          onRowClick={(j) => navigate(`/${slug}/careers/${j.id}`)}
          columns={[
            {
              key: "t",
              header: "Role",
              cell: (j) => (
                <div>
                  <p className="font-medium">{j.title}</p>
                  <p className="text-xs text-slate-500">
                    {j.company} · {j.location}
                  </p>
                </div>
              ),
            },
            { key: "ty", header: "Type", cell: (j) => j.type },
            { key: "r", header: "Referrer", cell: (j) => j.referrer },
            { key: "s", header: "Status", cell: (j) => <StatusBadge status={j.status} /> },
            { key: "p", header: "Posted", cell: (j) => formatDate(j.postedAt) },
          ]}
        />
      )}
      {tab === "mentors" && (
        <div className="grid gap-3 md:grid-cols-2">
          {mentors.map((m) => (
            <Card key={m.id}>
              <div className="flex items-center gap-3">
                <Avatar name={m.name} />
                <div className="flex-1">
                  <p className="font-medium">
                    {m.name} <span className="text-xs text-slate-500">· {m.cohort}</span>
                  </p>
                  <div className="flex gap-1">
                    {m.expertise.map((e) => (
                      <Badge key={e}>{e}</Badge>
                    ))}
                  </div>
                </div>
                <Badge tone="emerald">{m.match}% match</Badge>
              </div>
              <div className="mt-3 text-xs text-slate-500">
                Mentees {m.mentees}/{m.capacity}
              </div>
              <Progress value={(m.mentees / m.capacity) * 100} />
              <Button
                size="sm"
                variant="outline"
                className="mt-3"
                disabled={m.mentees >= m.capacity}
                onClick={() => toast(`Match request sent to ${m.name}`)}
              >
                Request match
              </Button>
            </Card>
          ))}
        </div>
      )}
      {tab === "biz" && (
        <Table
          rows={businesses}
          rowKey={(b) => b.id}
          columns={[
            { key: "n", header: "Business", cell: (b) => b.name },
            { key: "o", header: "Owner", cell: (b) => b.owner },
            { key: "c", header: "Category", cell: (b) => b.category },
            { key: "ci", header: "City", cell: (b) => b.city },
          ]}
        />
      )}
    </div>
  );
}

/** Job posting detail with referrer and status. */
export function JobDetail({ id }: { id: string }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const j = jobs.find((x) => x.id === id);
  if (!j) return <EmptyState icon={<LuUserPlus />} title="Job not found" />;
  return (
    <div className="space-y-4">
      <PageHeader
        title={j.title}
        description={`${j.company} · ${j.location} · ${j.type} · posted ${formatDate(j.postedAt)}`}
        actions={
          <Button
            variant={j.status === "open" ? "danger" : "primary"}
            onClick={() => toast(j.status === "open" ? "Job closed" : "Job reopened", "warning")}
          >
            {j.status === "open" ? "Close job" : "Reopen job"}
          </Button>
        }
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Card title="Referrer">
          <p className="font-medium">{j.referrer}</p>
        </Card>
        <Card title="Status">
          <StatusBadge status={j.status} />
        </Card>
        <Card title="Type">
          <p className="font-medium">{j.type}</p>
        </Card>
      </div>
      <Button variant="ghost" onClick={() => navigate(`/${slug}/careers`)}>
        ← Back to careers
      </Button>
    </div>
  );
}

/** RBAC matrix: roles × resource:action grants. */
export function Roles() {
  const toast = useStore((s) => s.toast);
  const [grants, setGrants] = useState(roleGrants);
  const roles = Object.keys(grants);
  const toggle = (role: string, g: string) => {
    if (role === "superadmin") {
      toast("superadmin grants are immutable", "warning");
      return;
    }
    setGrants((x) => ({
      ...x,
      [role]: x[role]?.includes(g) ? x[role].filter((y) => y !== g) : [...(x[role] ?? []), g],
    }));
  };
  return (
    <div className="space-y-4">
      <PageHeader
        title="Roles & permissions"
        description="Grants use resource:action keys; RPC methods map to the same keys."
        actions={<Button onClick={() => toast("Role matrix saved · audit logged")}>Save changes</Button>}
      />
      <Card padded={false} className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800">
              <th className="sticky left-0 bg-white p-2 text-left dark:bg-slate-900">Grant</th>
              {roles.map((r) => (
                <th key={r} className="p-2">
                  {r}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Object.entries(resourceActions)
              .flatMap(([res, acts]) => acts.map((a) => `${res}:${a}`))
              .map((g) => (
                <tr key={g} className="border-b border-slate-100 dark:border-slate-800/60">
                  <td className="sticky left-0 bg-white p-2 font-mono dark:bg-slate-900">{g}</td>
                  {roles.map((r) => (
                    <td key={r} className="p-2 text-center">
                      <input
                        type="checkbox"
                        aria-label={`${r} ${g}`}
                        checked={!!grants[r]?.includes(g)}
                        onChange={() => toggle(r, g)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
