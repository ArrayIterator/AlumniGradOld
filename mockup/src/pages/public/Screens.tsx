import { LuExternalLink, LuGraduationCap, LuRotateCcw } from "react-icons/lu";
import { Button, Card } from "../../components/ui";
import { articles, members, users } from "../../lib/fixtures";
import { PANEL_NAV } from "../../lib/panel-nav";
import { Link } from "../../lib/router";
import { useStore } from "../../lib/store";
import { SAMPLE_ROUTES } from "./ThemePreview";

/** Phase 0 index of every clickable screen, for reviewers. */
export function Screens() {
  const slug = useStore((s) => s.settings.panelSlug);
  const reset = useStore((s) => s.reset);
  const toast = useStore((s) => s.toast);
  const sections: { title: string; links: [string, string][] }[] = [
    { title: "Public theme (.hbs)", links: Object.entries(SAMPLE_ROUTES).map(([t, to]) => [`${t}.hbs`, to]) },
    {
      title: "Auth & OAuth",
      links: [
        ["Alumni / staff login + MFA", "/login"],
        ["Staff password reset", "/forgot"],
        ["Member login", "/portal/login"],
        ["Member register", "/portal/register"],
        ["Member password reset", "/portal/forgot"],
        ["OAuth consent (PKCE)", "/oauth/authorize?client_id=cl_9f2a"],
        ["Certificate verification", "/verify/NIT%2FCERT%2F2026%2F0412"],
      ],
    },
    {
      title: "Member portal",
      links: [
        ["Overview", "/portal"],
        ["Events", "/portal/events"],
        ["Event registration", "/portal/events/tech-careers-night-jakarta"],
        ["Ticket wallet", "/portal/tickets"],
        ["Certificates", "/portal/certificates"],
        ["Support", "/portal/support"],
        ["Support thread", "/portal/support/sup_1"],
        ["Orders", "/portal/orders"],
        ["Invoice", "/portal/orders/inv_1"],
        ["Account & security", "/portal/account"],
      ],
    },
    {
      title: `Internal panel (/${slug})`,
      links: [
        ...PANEL_NAV.map((n): [string, string] => [n.label, `/${slug}${n.path}`]),
        ["Article editor", `/${slug}/articles/${articles[0]?.id}`],
        ["New article", `/${slug}/articles/new`],
        ["Page detail", `/${slug}/pages/${articles.find((a) => a.type === "page")?.id}`],
        [
          "Announcement detail",
          `/${slug}/announcements/${articles.find((a) => a.type === "announcement")?.id}`,
        ],
        ["User profile", `/${slug}/users/${users[0]?.id}`],
        ["Member detail", `/${slug}/members/${members[0]?.id}`],
        ["Forum thread", `/${slug}/forum/ft_1`],
        ["Job detail", `/${slug}/careers/job_1`],
        ["Agenda detail", `/${slug}/agenda/agd_1`],
        ["Event detail", `/${slug}/events/evt_1`],
        ["Certificate detail", `/${slug}/certificates/crt_1`],
        ["Support thread", `/${slug}/support/sup_1`],
        ["Order detail", `/${slug}/commerce/orders/ord_1`],
        ["Campaign detail", `/${slug}/campaigns/cmp_1`],
        ["Invoice", `/${slug}/commerce/invoices/inv_1`],
        ["Translations & i18n", `/${slug}/translations`],
        ["Timezone & ISO", `/${slug}/timezone`],
      ],
    },
  ];
  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="flex flex-wrap items-center gap-3">
        <LuGraduationCap className="text-brand-600" size={32} />
        <div>
          <h1 className="text-2xl font-semibold">AlumniGrad — Phase 0 screens</h1>
          <p className="text-sm text-slate-500">
            Clickable mockup with deterministic fixtures. No backend, database or crypto is running.
          </p>
        </div>
        <Button
          variant="outline"
          className="ml-auto"
          icon={<LuRotateCcw />}
          onClick={() => {
            reset();
            toast("Mock data reset");
          }}
        >
          Reset mock data
        </Button>
      </header>
      <div className="grid gap-4 md:grid-cols-2">
        {sections.map((s) => (
          <Card key={s.title} title={s.title}>
            <ul className="grid grid-cols-2 gap-1 text-sm">
              {s.links.map(([label, to]) => (
                <li key={to}>
                  <Link to={to} className="inline-flex items-center gap-1 text-brand-600 hover:underline">
                    {label} <LuExternalLink size={11} />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </div>
  );
}
