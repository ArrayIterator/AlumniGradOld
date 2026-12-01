import { LuCompass } from "react-icons/lu";
import { Button, EmptyState } from "../../components/ui";
import { matchPath, type Route } from "../../lib/router";
import { useStore } from "../../lib/store";
import { CampaignsPage, CommercePage, InvoiceAdmin } from "./Commerce";
import { Careers, Forum, MembersList, Roles, UserDetail, UsersList } from "./Community";
import { ArticleEditor, ContentList, MediaLibrary, Newsletter } from "./Content";
import {
  AgendaPage,
  CertificatesPage,
  EventDetail,
  EventsList,
  Scanner,
  SupportDesk,
  SupportThreadAdmin,
} from "./Operations";
import { AiMcp, LogsPage, ModulesPage, SettingsPage, ThemesPage } from "./System";
import { Analytics, Overview } from "./Workspace";

/** Routes inside the dynamic panel slug. */
export function PanelRoutes({ route }: { route: Route }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const modules = useStore((s) => s.modules);
  const rel = route.path.slice(slug.length + 1) || "/";
  const id = (pattern: string) => matchPath(pattern, rel)?.id;
  const off = (key: keyof typeof modules) => !modules[key];
  const disabled = (
    <EmptyState
      icon={<LuCompass />}
      title="Module disabled"
      action={<Button to={`/${slug}/modules`}>Manage modules</Button>}
    >
      Enable it to access this page.
    </EmptyState>
  );

  switch (rel) {
    case "/":
      return <Overview />;
    case "/analytics":
      return <Analytics />;
    case "/articles":
      return <ContentList key="post" type="post" route={route} />;
    case "/pages":
      return <ContentList key="page" type="page" route={route} />;
    case "/announcements":
      return <ContentList key="announcement" type="announcement" route={route} />;
    case "/media":
      return <MediaLibrary />;
    case "/newsletter":
      return <Newsletter />;
    case "/users":
      return <UsersList route={route} />;
    case "/members":
      return <MembersList route={route} />;
    case "/forum":
      return off("forum") ? disabled : <Forum />;
    case "/careers":
      return off("careers") ? disabled : <Careers />;
    case "/roles":
      return <Roles />;
    case "/agenda":
      return off("agenda") ? disabled : <AgendaPage />;
    case "/events":
      return off("events") ? disabled : <EventsList />;
    case "/scanner":
      return off("events") ? disabled : <Scanner route={route} />;
    case "/certificates":
      return off("certificates") ? disabled : <CertificatesPage />;
    case "/support":
      return off("support") ? disabled : <SupportDesk route={route} />;
    case "/commerce":
      return off("commerce") ? disabled : <CommercePage route={route} />;
    case "/campaigns":
      return off("campaigns") ? disabled : <CampaignsPage />;
    case "/themes":
      return <ThemesPage />;
    case "/ai":
      return off("ai-mcp") ? disabled : <AiMcp route={route} />;
    case "/logs":
      return <LogsPage route={route} />;
    case "/modules":
      return <ModulesPage />;
    case "/settings":
      return <SettingsPage route={route} />;
  }
  const articleId = id("/articles/:id");
  if (articleId) return <ArticleEditor key={articleId} id={articleId} route={route} />;
  const userId = id("/users/:id");
  if (userId) return <UserDetail id={userId} />;
  const eventId = id("/events/:id");
  if (eventId) return <EventDetail id={eventId} />;
  const supportId = id("/support/:id");
  if (supportId) return <SupportThreadAdmin id={supportId} />;
  const invoiceId = id("/commerce/invoices/:id");
  if (invoiceId) return <InvoiceAdmin id={invoiceId} />;
  return (
    <EmptyState
      icon={<LuCompass />}
      title="Page not found"
      action={<Button to={`/${slug}`}>Panel home</Button>}
    />
  );
}
