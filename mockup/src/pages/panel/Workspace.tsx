import { useState } from "react";
import {
  LuCalendarDays,
  LuDownload,
  LuFilePlus,
  LuLifeBuoy,
  LuReceipt,
  LuTicket,
  LuUserPlus,
  LuUsers,
} from "react-icons/lu";
import {
  Avatar,
  BarChart,
  Button,
  Card,
  LineChart,
  PageHeader,
  Progress,
  Segmented,
  Stat,
  StatusBadge,
} from "../../components/ui";
import {
  activityFeed,
  analyticsDaily,
  cohortGrowth,
  currentUser,
  events,
  formatDateTime,
  formatIDR,
  geoDistribution,
} from "../../lib/fixtures";
import { Link } from "../../lib/router";
import { useStore } from "../../lib/store";

/** Panel overview: KPIs, growth, activity and quick actions. */
export function Overview() {
  const slug = useStore((s) => s.settings.panelSlug);
  const tickets = useStore((s) => s.supportTickets);
  const articles = useStore((s) => s.articles);
  const open = tickets.filter((t) => t.status === "open").length;
  return (
    <div className="space-y-6">
      <PageHeader
        title={`Good afternoon, ${currentUser.name.split(" ")[0]}`}
        description="Here's what's happening across the alumni network."
        actions={
          <>
            <Button variant="outline" icon={<LuUserPlus />} to={`/${slug}/users?invite=1`}>
              Invite alumni
            </Button>
            <Button icon={<LuFilePlus />} to={`/${slug}/articles/new`}>
              New article
            </Button>
          </>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Verified alumni"
          value="48,212"
          delta={3.2}
          icon={<LuUsers />}
          hint="+1,204 this month"
        />
        <Stat label="Event registrations" value="1,169" delta={12.4} icon={<LuTicket />} />
        <Stat label="Open support tickets" value={open} delta={-8} icon={<LuLifeBuoy />} />
        <Stat
          label="Revenue (30d)"
          value={formatIDR(analyticsDaily.reduce((s, d) => s + d.revenue, 0))}
          delta={5.1}
          icon={<LuReceipt />}
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card
          title="Traffic — last 30 days"
          className="lg:col-span-2"
          actions={
            <Link to={`/${slug}/analytics`} className="text-sm text-brand-600">
              Analytics →
            </Link>
          }
        >
          <LineChart data={analyticsDaily.map((d) => d.pageviews)} />
        </Card>
        <Card title="Alumni by graduation year">
          <BarChart
            data={cohortGrowth.slice(-6).map((c) => ({ label: String(c.year).slice(2), value: c.alumni }))}
          />
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Recent activity" className="lg:col-span-2">
          <ul className="space-y-3">
            {activityFeed.map((a) => (
              <li key={a.at + a.who} className="flex items-center gap-3 text-sm">
                <Avatar name={a.who} size={28} />
                <span className="flex-1">
                  <b>{a.who}</b> {a.what} <span className="text-brand-600">{a.target}</span>
                </span>
                <span className="text-xs text-slate-500">{formatDateTime(a.at)}</span>
              </li>
            ))}
          </ul>
        </Card>
        <div className="space-y-4">
          <Card title="Upcoming events">
            <ul className="space-y-3">
              {events
                .filter((e) => e.status === "published")
                .map((e) => (
                  <li key={e.id}>
                    <Link to={`/${slug}/events/${e.id}`} className="block text-sm hover:text-brand-600">
                      <p className="font-medium">{e.title}</p>
                      <p className="mb-1 text-xs text-slate-500">
                        <LuCalendarDays className="inline" /> {formatDateTime(e.start)} · {e.registered}/
                        {e.capacity}
                      </p>
                      <Progress value={(e.registered / e.capacity) * 100} />
                    </Link>
                  </li>
                ))}
            </ul>
          </Card>
          <Card title="Review queue">
            <ul className="space-y-2 text-sm">
              {articles
                .filter((a) => a.status === "pending_review" || a.status === "draft")
                .slice(0, 4)
                .map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-2">
                    <Link to={`/${slug}/articles/${a.id}`} className="truncate hover:text-brand-600">
                      {a.title}
                    </Link>
                    <StatusBadge status={a.status} />
                  </li>
                ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Web analytics: traffic, conversions, geography and devices. */
export function Analytics() {
  const [metric, setMetric] = useState<"pageviews" | "visitors" | "signups" | "revenue">("pageviews");
  const toast = useStore((s) => s.toast);
  const total = geoDistribution.reduce((s, g) => s + g.count, 0);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Analytics"
        description="First-party, cookie-less analytics aggregated server-side."
        actions={
          <Button
            variant="outline"
            icon={<LuDownload />}
            onClick={() => toast("analytics-2026-11.csv exported", "info")}
          >
            Export CSV
          </Button>
        }
      />
      <Card
        title="Trend"
        actions={
          <Segmented
            size="sm"
            value={metric}
            onChange={setMetric}
            options={[
              { value: "pageviews", label: "Pageviews" },
              { value: "visitors", label: "Visitors" },
              { value: "signups", label: "Sign-ups" },
              { value: "revenue", label: "Revenue" },
            ]}
          />
        }
      >
        <LineChart data={analyticsDaily.map((d) => d[metric])} height={220} />
        <div className="mt-2 flex justify-between text-xs text-slate-500">
          <span>{analyticsDaily[0]?.date}</span>
          <span>{analyticsDaily.at(-1)?.date}</span>
        </div>
      </Card>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Top countries (GeoIP)">
          <ul className="space-y-2 text-sm">
            {geoDistribution.map((g) => (
              <li key={g.code}>
                <div className="flex justify-between">
                  <span>{g.country}</span>
                  <span className="text-slate-500">{g.count.toLocaleString()}</span>
                </div>
                <Progress value={(g.count / total) * 100} />
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Top pages">
          <ul className="space-y-2 text-sm">
            {[
              ["/", 41230],
              ["/events/homecoming-2026", 18220],
              ["/announcements", 9120],
              ["/post/class-of-2016-reunion-recap-10-years-of-impact", 6480],
              ["/agenda", 3110],
            ].map(([p, v]) => (
              <li key={p} className="flex justify-between gap-2">
                <span className="truncate font-mono text-xs">{p}</span>
                <span className="text-slate-500">{Number(v).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Devices">
          <BarChart
            data={[
              { label: "Mobile", value: 61 },
              { label: "Desktop", value: 34 },
              { label: "Tablet", value: 5 },
            ]}
            color="#10b981"
          />
        </Card>
      </div>
    </div>
  );
}
