import { useState } from "react";
import { LuDownload, LuPlay, LuPlus, LuRefreshCw, LuTriangleAlert } from "react-icons/lu";
import {
  Badge,
  Button,
  Callout,
  Card,
  Drawer,
  Field,
  Input,
  Modal,
  PageHeader,
  Segmented,
  Select,
  Switch,
  Table,
  Tabs,
  Textarea,
} from "../../components/ui";
import {
  emailProviders,
  formatDateTime,
  geocodingProviders,
  geoipProviders,
  type LogEntry,
  logs,
  type McpDeclaration,
  mcpRules,
  oauthClients,
  type Severity,
  themesList,
} from "../../lib/fixtures";
import { IANA_TIMEZONES } from "../../lib/i18n";
import { isReadOnlySelect, isRpcMethod, validateArgon2id } from "../../lib/policy";
import { navigate, type Route } from "../../lib/router";
import {
  type ColorScheme,
  type ModuleKey,
  type Settings,
  type ThemePolicy,
  useStore,
  validatePanelSlug,
} from "../../lib/store";
import { OPTIONAL_TEMPLATES, REQUIRED_TEMPLATES } from "../../lib/theme-engine";

/** Theme manager with template coverage and preview. */
export function ThemesPage() {
  const settings = useStore((s) => s.settings);
  const update = useStore((s) => s.updateSettings);
  const toast = useStore((s) => s.toast);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Themes"
        description="Public site themes are Handlebars (.hbs) with a strict fallback hierarchy."
        actions={
          <Button
            variant="outline"
            onClick={() => toast("Upload .zip theme — validated for required templates (mock)", "info")}
          >
            Upload theme
          </Button>
        }
      />
      <div className="grid gap-4 md:grid-cols-3">
        {themesList.map((t) => {
          const active = settings.activeTheme === t.slug;
          return (
            <Card key={t.slug} padded={false} className="overflow-hidden">
              <img src={t.preview} alt="" className="aspect-video w-full object-cover" />
              <div className="space-y-2 p-4">
                <div className="flex items-center justify-between">
                  <p className="font-semibold">{t.name}</p>
                  {active && <Badge tone="emerald">active</Badge>}
                </div>
                <p className="text-xs text-slate-500">
                  v{t.version} · {t.author}
                </p>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" to="/">
                    Preview
                  </Button>
                  <Button
                    size="sm"
                    disabled={active}
                    onClick={() => {
                      update({ activeTheme: t.slug });
                      toast(`${t.name} activated · template cache flushed`);
                    }}
                  >
                    Activate
                  </Button>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
      <Card title="Template coverage — default">
        <div className="flex flex-wrap gap-1.5">
          {REQUIRED_TEMPLATES.map((t) => (
            <Badge key={t} tone="brand">
              {t}.hbs · required
            </Badge>
          ))}
          {OPTIONAL_TEMPLATES.map((t) => (
            <Badge key={t}>{t}.hbs</Badge>
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Missing optional templates fall back (e.g. announcement → page → singular). Toggle presence live in
          the public preview toolbar.
        </p>
      </Card>
    </div>
  );
}

/** AI & MCP console: declarations, rules, OAuth clients and playground. */
export function AiMcp({ route }: { route: Route }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const decls = useStore((s) => s.mcpDeclarations);
  const save = useStore((s) => s.saveDeclaration);
  const toast = useStore((s) => s.toast);
  const tab = route.query.get("tab") ?? "declarations";
  const [edit, setEdit] = useState<McpDeclaration | null>(null);
  const [prompt, setPrompt] = useState("How many alumni registered for Homecoming 2026 by city?");
  const [out, setOut] = useState<string[]>([]);
  const base = `/${slug}/ai`;
  const run = () =>
    setOut([
      `→ tools/call events_by_city {"event_id":"evt_1"}`,
      `  rule mask-contact-fields: n/a · rule rate-limit-external: 3/30`,
      `← [{"city":"Bandung","count":412},{"city":"Jakarta","count":301},{"city":"Surabaya","count":88}]`,
      `Assistant: Bandung leads with 412 registrations, followed by Jakarta (301) and Surabaya (88).`,
    ]);
  return (
    <div className="space-y-4">
      <PageHeader
        title="AI & MCP"
        description="MCP server at /api/mcp · OAuth 2.1 + PKCE · every call is rule-checked and logged."
        actions={
          tab === "declarations" ? (
            <Button
              icon={<LuPlus />}
              onClick={() =>
                setEdit({
                  id: `mcd_${Date.now()}`,
                  kind: "tool",
                  name: "",
                  description: "",
                  binding: "rpc",
                  target: "",
                  enabled: true,
                })
              }
            >
              New declaration
            </Button>
          ) : undefined
        }
      />
      <Tabs
        value={tab}
        items={["declarations", "rules", "clients", "playground"].map((t) => ({
          id: t,
          label: t,
          to: `${base}?tab=${t}`,
        }))}
      />
      {tab === "declarations" && (
        <Table
          rows={decls}
          rowKey={(d) => d.id}
          onRowClick={setEdit}
          columns={[
            { key: "k", header: "Kind", cell: (d) => <Badge tone="violet">{d.kind}</Badge> },
            {
              key: "n",
              header: "Name",
              cell: (d) => (
                <div>
                  <p className="font-mono text-xs font-medium">{d.name}</p>
                  <p className="text-xs text-slate-500">{d.description}</p>
                </div>
              ),
            },
            { key: "b", header: "Binding", cell: (d) => <Badge>{d.binding}</Badge> },
            {
              key: "t",
              header: "Target",
              cell: (d) => <span className="block max-w-xs truncate font-mono text-xs">{d.target}</span>,
            },
            {
              key: "e",
              header: "Enabled",
              cell: (d) => <Switch checked={d.enabled} onChange={(enabled) => save({ ...d, enabled })} />,
            },
          ]}
        />
      )}
      {tab === "rules" && (
        <Table
          rows={mcpRules}
          rowKey={(r) => r.id}
          columns={[
            { key: "n", header: "Rule", cell: (r) => <span className="font-mono text-xs">{r.name}</span> },
            { key: "m", header: "Match", cell: (r) => <span className="font-mono text-xs">{r.match}</span> },
            {
              key: "e",
              header: "Effect",
              cell: (r) => <Badge tone={r.effect === "require_approval" ? "amber" : "sky"}>{r.effect}</Badge>,
            },
            { key: "d", header: "Detail", cell: (r) => r.detail },
            {
              key: "on",
              header: "On",
              cell: (r) => (
                <Switch
                  checked={r.enabled}
                  onChange={() => toast(`Rule ${r.name} toggled · audit logged`, "info")}
                />
              ),
            },
          ]}
        />
      )}
      {tab === "clients" && (
        <Table
          rows={oauthClients}
          rowKey={(c) => c.id}
          columns={[
            {
              key: "n",
              header: "Client",
              cell: (c) => (
                <div>
                  <p className="font-medium">{c.name}</p>
                  <p className="font-mono text-xs text-slate-500">{c.id}</p>
                </div>
              ),
            },
            { key: "t", header: "Type", cell: (c) => <Badge>{c.type}</Badge> },
            { key: "g", header: "Grants", cell: (c) => c.grants.join(", ") },
            {
              key: "s",
              header: "Scopes",
              cell: (c) => (
                <div className="flex flex-wrap gap-1">
                  {c.scopes.map((s) => (
                    <Badge key={s} tone="sky">
                      {s}
                    </Badge>
                  ))}
                </div>
              ),
            },
            {
              key: "x",
              header: "",
              cell: (c) => (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => navigate(`/oauth/authorize?client_id=${c.id}`)}
                >
                  Consent preview
                </Button>
              ),
            },
          ]}
        />
      )}
      {tab === "playground" && (
        <Card className="space-y-3">
          <Field label="Model">
            <Select>
              <option>Gemini Nano (in-browser, on-device)</option>
              <option>Claude via MCP (OAuth client cl_9f2a)</option>
              <option>OpenAI-compatible endpoint</option>
            </Select>
          </Field>
          <Field label="Prompt">
            <Textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </Field>
          <Button icon={<LuPlay />} onClick={run}>
            Run
          </Button>
          {out.length > 0 && (
            <pre className="overflow-x-auto rounded-lg bg-slate-950 p-3 text-xs text-emerald-300">
              {out.join("\n")}
            </pre>
          )}
        </Card>
      )}
      <Drawer
        open={!!edit}
        onClose={() => setEdit(null)}
        title={edit?.name || "New declaration"}
        width="max-w-lg"
        footer={
          <Button
            onClick={() => {
              if (edit) {
                save(edit);
                toast("Declaration saved · schema validated");
              }
              setEdit(null);
            }}
          >
            Save
          </Button>
        }
      >
        {edit && (
          <div className="space-y-3">
            <Field label="Kind">
              <Segmented
                value={edit.kind}
                onChange={(kind) => setEdit({ ...edit, kind })}
                options={[
                  { value: "tool", label: "Tool" },
                  { value: "resource", label: "Resource" },
                  { value: "prompt", label: "Prompt" },
                ]}
              />
            </Field>
            <Field label="Name">
              <Input
                value={edit.name}
                onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                className="font-mono"
              />
            </Field>
            <Field label="Description">
              <Textarea
                rows={2}
                value={edit.description}
                onChange={(e) => setEdit({ ...edit, description: e.target.value })}
              />
            </Field>
            <Field label="Binding">
              <Segmented
                value={edit.binding}
                onChange={(binding) => setEdit({ ...edit, binding })}
                options={[
                  { value: "rpc", label: "RPC method" },
                  { value: "sql", label: "Read-only SQL" },
                  { value: "webhook", label: "Webhook" },
                ]}
              />
            </Field>
            <Field
              label={
                edit.binding === "rpc"
                  ? "RPC method (dot namespace)"
                  : edit.binding === "sql"
                    ? "Parameterized SELECT"
                    : "HTTPS URL"
              }
              error={
                edit.binding === "rpc" && edit.target && !isRpcMethod(edit.target)
                  ? "Must look like resource.action"
                  : edit.binding === "sql" && edit.target && !isReadOnlySelect(edit.target)
                    ? "Only a single read-only SELECT is allowed"
                    : null
              }
            >
              {edit.binding === "sql" ? (
                <Textarea
                  rows={4}
                  className="font-mono text-xs"
                  value={edit.target}
                  onChange={(e) => setEdit({ ...edit, target: e.target.value })}
                />
              ) : (
                <Input
                  className="font-mono"
                  value={edit.target}
                  onChange={(e) => setEdit({ ...edit, target: e.target.value })}
                />
              )}
            </Field>
            <Switch
              checked={edit.enabled}
              onChange={(enabled) => setEdit({ ...edit, enabled })}
              label="Enabled"
            />
          </div>
        )}
      </Drawer>
    </div>
  );
}

const SEVS: Severity[] = ["debug", "info", "warn", "error", "fatal"];
const SEV_TONE = { debug: "slate", info: "sky", warn: "amber", error: "rose", fatal: "rose" } as const;

/** Structured log viewer with severity/correlation filters. */
export function LogsPage({ route }: { route: Route }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const tab = (route.query.get("tab") ?? "system") as keyof typeof logs;
  const [min, setMin] = useState<Severity>("debug");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<LogEntry | null>(null);
  const rows = (logs[tab] ?? []).filter(
    (l) =>
      SEVS.indexOf(l.severity) >= SEVS.indexOf(min) &&
      `${l.message} ${l.correlationId} ${l.actor ?? ""}`.toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <div className="space-y-4">
      <PageHeader
        title="Logs"
        description="JSON lines · retention: system 30d, access 14d, audit 365d, mcp 90d."
        actions={
          <Button
            variant="outline"
            icon={<LuDownload />}
            onClick={() => toast(`${tab}-logs.ndjson exported`, "info")}
          >
            Export
          </Button>
        }
      />
      <Tabs
        value={tab}
        items={(["system", "access", "audit", "mcp"] as const).map((t) => ({
          id: t,
          label: t,
          count: logs[t].length,
          to: `/${slug}/logs?tab=${t}`,
        }))}
      />
      <div className="flex flex-wrap gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Filter message, correlation id, actor…"
          className="h-9 max-w-sm"
        />
        <Select value={min} onChange={(e) => setMin(e.target.value as Severity)} className="h-9 w-36">
          {SEVS.map((s) => (
            <option key={s} value={s}>
              ≥ {s}
            </option>
          ))}
        </Select>
      </div>
      <Table
        rows={rows}
        rowKey={(l) => l.id}
        onRowClick={setSel}
        columns={[
          {
            key: "t",
            header: "Time",
            cell: (l) => <span className="whitespace-nowrap font-mono text-xs">{formatDateTime(l.at)}</span>,
          },
          { key: "s", header: "Level", cell: (l) => <Badge tone={SEV_TONE[l.severity]}>{l.severity}</Badge> },
          {
            key: "m",
            header: "Message",
            cell: (l) => <span className="font-mono text-xs">{l.message}</span>,
          },
          {
            key: "a",
            header: tab === "audit" || tab === "mcp" ? "Actor" : "Source",
            cell: (l) => l.actor ?? l.source,
          },
          { key: "g", header: "Geo", cell: (l) => <span className="text-xs">{l.geo}</span> },
        ]}
      />
      <Drawer open={!!sel} onClose={() => setSel(null)} title="Log entry" width="max-w-xl">
        {sel && (
          <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg bg-slate-950 p-3 text-xs text-slate-200">
            {JSON.stringify(sel, null, 2)}
          </pre>
        )}
      </Drawer>
    </div>
  );
}

const MODULE_INFO: Record<ModuleKey, string> = {
  "ai-mcp": "MCP server, OAuth clients and AI playground",
  forum: "Discussion boards",
  agenda: "Institutional calendar & .ics",
  events: "Events, tickets and QR check-in",
  certificates: "Certificates and digital ID cards",
  support: "Helpdesk tickets",
  commerce: "Products, orders, invoices",
  careers: "Jobs, mentorship, business directory",
  campaigns: "Fundraising and donations",
};

/** Module toggles. */
export function ModulesPage() {
  const modules = useStore((s) => s.modules);
  const toggle = useStore((s) => s.toggleModule);
  const toast = useStore((s) => s.toast);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Modules"
        description="Disabling a module hides its routes, RPC methods and MCP tools. Data is retained."
      />
      <div className="grid gap-3 md:grid-cols-2">
        {(Object.keys(MODULE_INFO) as ModuleKey[]).map((k) => (
          <Card key={k}>
            <Switch
              checked={modules[k]}
              onChange={() => {
                toggle(k);
                toast(`${k} ${modules[k] ? "disabled" : "enabled"} · RPC module.toggle`, "info");
              }}
              label={<span className="font-medium capitalize">{k.replace("-", " & ")}</span>}
              description={MODULE_INFO[k]}
            />
          </Card>
        ))}
      </div>
    </div>
  );
}

/** Superadmin settings with governance guards. */
export function SettingsPage({ route }: { route: Route }) {
  const settings = useStore((s) => s.settings);
  const update = useStore((s) => s.updateSettings);
  const toast = useStore((s) => s.toast);
  const tab = route.query.get("tab") ?? "general";
  const [draft, setDraft] = useState<Settings>(settings);
  const [risk, setRisk] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const slugError = validatePanelSlug(draft.panelSlug);
  const argonError = validateArgon2id(draft.argonMemoryKib, draft.argonParallelism);
  const set = (p: Partial<Settings>) => setDraft((d) => ({ ...d, ...p }));
  const risky =
    draft.siteUrl !== settings.siteUrl ||
    (draft.hostMode === "allow_any" && settings.hostMode !== "allow_any");
  const commit = () => {
    const slugChanged = draft.panelSlug !== settings.panelSlug;
    update(draft);
    setRisk(false);
    setConfirmText("");
    toast("Settings saved · RPC settings.update · audit logged");
    if (slugChanged) navigate(`/${draft.panelSlug}/settings?tab=${tab}`);
  };
  const saveClick = () => {
    if (slugError || argonError) return;
    if (risky) setRisk(true);
    else commit();
  };
  const base = `/${settings.panelSlug}/settings`;
  return (
    <div className="space-y-4">
      <PageHeader
        title="Settings"
        description="Superadmin only."
        actions={
          <Button onClick={saveClick} disabled={!!slugError || !!argonError}>
            Save changes
          </Button>
        }
      />
      <Tabs
        value={tab}
        items={["general", "appearance", "locale", "registration", "security", "uploads", "integrations"].map(
          (t) => ({
            id: t,
            label: t,
            to: `${base}?tab=${t}`,
          }),
        )}
      />
      {tab === "general" && (
        <Card className="grid gap-4 md:grid-cols-2">
          <Field label="Site URL" hint="Canonical origin for links, OAuth redirects and signed URLs.">
            <Input value={draft.siteUrl} onChange={(e) => set({ siteUrl: e.target.value })} />
          </Field>
          <Field label="Host handling">
            <Select
              value={draft.hostMode}
              onChange={(e) => set({ hostMode: e.target.value as Settings["hostMode"] })}
            >
              <option value="force_redirect">Force redirect to site URL</option>
              <option value="allow_any">Allow any Host header (risky)</option>
            </Select>
          </Field>
          <Field
            label="Panel slug"
            hint={`Panel lives at ${draft.siteUrl}/${draft.panelSlug}`}
            error={slugError}
          >
            <Input
              value={draft.panelSlug}
              onChange={(e) => set({ panelSlug: e.target.value.toLowerCase() })}
              className="font-mono"
            />
          </Field>
          <div className="space-y-3">
            <Switch
              checked={draft.maintenanceMode}
              onChange={(maintenanceMode) => set({ maintenanceMode })}
              label="Maintenance mode"
              description="Public site renders maintenance.hbs with HTTP 503; panel stays reachable."
            />
          </div>
        </Card>
      )}
      {tab === "appearance" && (
        <Card className="space-y-4">
          <Field label="Color scheme policy">
            <Segmented<ThemePolicy>
              value={draft.themePolicy}
              onChange={(themePolicy) => set({ themePolicy })}
              options={[
                { value: "all_enabled", label: "User choice" },
                { value: "dark_only", label: "Dark only" },
                { value: "light_only", label: "Light only" },
              ]}
            />
          </Field>
          <Field
            label="Default scheme"
            hint="Used before a user picks one; resolved pre-paint to avoid FOUC."
          >
            <Segmented<ColorScheme>
              value={draft.defaultTheme}
              onChange={(defaultTheme) => set({ defaultTheme })}
              options={[
                { value: "system", label: "System" },
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
              ]}
            />
          </Field>
        </Card>
      )}
      {tab === "locale" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="space-y-4">
            <Field
              label="Default timezone"
              hint="Institutional default (IANA). Users/members may override it in their profile."
            >
              <Select
                value={draft.defaultTimezone}
                onChange={(e) => set({ defaultTimezone: e.target.value })}
              >
                {IANA_TIMEZONES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label} (UTC{t.offset})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Default locale" hint="ISO 639-1 locale used when no prefix or cookie matches.">
              <Select value={draft.defaultLocale} onChange={(e) => set({ defaultLocale: e.target.value })}>
                {draft.enabledLocales.map((locale) => (
                  <option key={locale} value={locale}>
                    {locale}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Enabled locales" hint="The default locale must stay enabled.">
              <div className="flex flex-wrap gap-2">
                {(["id", "en"] as const).map((locale) => {
                  const enabled = draft.enabledLocales.includes(locale);
                  const isDefault = draft.defaultLocale === locale;
                  return (
                    <Button
                      key={locale}
                      size="sm"
                      variant={enabled ? "primary" : "outline"}
                      disabled={isDefault && enabled}
                      onClick={() =>
                        set({
                          enabledLocales: enabled
                            ? draft.enabledLocales.filter((l) => l !== locale)
                            : [...draft.enabledLocales, locale],
                        })
                      }
                    >
                      {locale}
                      {isDefault ? " · default" : ""}
                    </Button>
                  );
                })}
              </div>
            </Field>
            <Field
              label="Locale routing mode"
              hint="prefix_optional serves /en/… and /id/…; cookie_header reads the locale cookie instead."
            >
              <Segmented<Settings["localeRoutingMode"]>
                value={draft.localeRoutingMode}
                onChange={(localeRoutingMode) => set({ localeRoutingMode })}
                options={[
                  { value: "prefix_optional", label: "URL prefix" },
                  { value: "cookie_header", label: "Cookie / header" },
                ]}
              />
            </Field>
          </Card>
          <Card title="Where these apply">
            <ul className="space-y-2 text-sm text-slate-600">
              <li>Public dates render in the default timezone with an explicit zone label (e.g. WIB).</li>
              <li>
                Public pages are reachable at <span className="font-mono">/{draft.defaultLocale}/…</span> and
                at unprefixed paths in prefix mode.
              </li>
              <li>
                Manage the strings themselves in{" "}
                <a className="font-medium text-blue-700" href={`/${settings.panelSlug}/translations`}>
                  Translations &amp; i18n
                </a>{" "}
                and per-user overrides in{" "}
                <a className="font-medium text-blue-700" href={`/${settings.panelSlug}/timezone`}>
                  Timezone &amp; ISO
                </a>
                .
              </li>
            </ul>
            <p className="mt-3 font-mono text-xs text-slate-500">
              {new Intl.DateTimeFormat(draft.defaultLocale === "id" ? "id-ID" : "en-GB", {
                dateStyle: "full",
                timeStyle: "short",
                timeZone: draft.defaultTimezone,
                timeZoneName: "short",
              }).format(new Date())}
            </p>
          </Card>
        </div>
      )}
      {tab === "registration" && (
        <Card className="space-y-4">
          <Switch
            checked={draft.allowUserRegistration}
            onChange={(allowUserRegistration) => set({ allowUserRegistration })}
            label="Allow alumni self-registration (users)"
            description="Requires alumni verification before panel access."
          />
          <Switch
            checked={draft.allowMemberRegistration}
            onChange={(allowMemberRegistration) => set({ allowMemberRegistration })}
            label="Allow external member registration"
          />
          <Field label="Default status for new accounts">
            <Select
              value={draft.defaultRegistrationStatus}
              onChange={(e) =>
                set({ defaultRegistrationStatus: e.target.value as Settings["defaultRegistrationStatus"] })
              }
            >
              <option value="pending">pending (manual approval)</option>
              <option value="active">active</option>
            </Select>
          </Field>
        </Card>
      )}
      {tab === "security" && (
        <Card className="grid gap-4 md:grid-cols-2">
          <Field label="Argon2id memory (KiB)" hint="Default 20480 · minimum 8192" error={argonError}>
            <Input
              type="number"
              value={draft.argonMemoryKib}
              onChange={(e) => set({ argonMemoryKib: Number(e.target.value) })}
            />
          </Field>
          <Field label="Argon2id parallelism" hint="Default 2 · minimum 1">
            <Input
              type="number"
              value={draft.argonParallelism}
              onChange={(e) => set({ argonParallelism: Number(e.target.value) })}
            />
          </Field>
          <Switch
            checked={draft.allowPasswordReset}
            onChange={(allowPasswordReset) => set({ allowPasswordReset })}
            label="Self-service password reset"
          />
          <Switch
            checked={draft.passkeyRecovery}
            onChange={(passkeyRecovery) => set({ passkeyRecovery })}
            label="Passkey account recovery"
          />
        </Card>
      )}
      {tab === "uploads" && (
        <Card className="grid gap-4 md:grid-cols-2">
          <Field label="Chunk size (KB)">
            <Input
              type="number"
              value={draft.chunkSizeKb}
              onChange={(e) => set({ chunkSizeKb: Number(e.target.value) })}
            />
          </Field>
          <Field label="Max file size (MB)">
            <Input
              type="number"
              value={draft.maxFileSizeMb}
              onChange={(e) => set({ maxFileSizeMb: Number(e.target.value) })}
            />
          </Field>
          <Callout tone="info">
            MIME type is sniffed from magic bytes; extension mismatches are rejected. Images are re-encoded
            (EXIF stripped) with thumb/medium variants.
          </Callout>
        </Card>
      )}
      {tab === "integrations" && (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="GeoIP databases">
            <ul className="space-y-3 text-sm">
              {geoipProviders.map((g) => (
                <li key={g.id}>
                  <p className="font-medium">{g.name}</p>
                  <p className="text-xs text-slate-500">
                    {g.mode} · {g.schedule}
                  </p>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<LuRefreshCw />}
                    onClick={() => toast(`${g.name} download queued · hot-swap on completion`, "info")}
                  >
                    Update now
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Geocoding">
            <ul className="space-y-2 text-sm">
              {geocodingProviders.map((g) => (
                <li key={g.id} className="flex items-start justify-between gap-2">
                  <div>
                    <p>{g.name}</p>
                    <p className="text-xs text-slate-500">{g.note}</p>
                  </div>
                  {g.active ? (
                    <Badge tone="emerald">active</Badge>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => toast(`${g.name} activated`, "info")}>
                      Use
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Outbound email">
            <ul className="space-y-2 text-sm">
              {emailProviders.map((e) => (
                <li key={e.id} className="flex items-start justify-between gap-2">
                  <div>
                    <p>{e.name}</p>
                    <p className="text-xs text-slate-500">{e.detail}</p>
                  </div>
                  {e.active ? (
                    <Badge tone="emerald">active</Badge>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => toast(`Configure ${e.name} (mock)`, "info")}
                    >
                      Configure
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
      <Modal
        open={risk}
        onClose={() => setRisk(false)}
        title={
          <span className="flex items-center gap-2 text-rose-600">
            <LuTriangleAlert /> High-risk change
          </span>
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setRisk(false)}>
              Cancel
            </Button>
            <Button variant="danger" disabled={confirmText !== "CONFIRM"} onClick={commit}>
              Apply change
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          {draft.siteUrl !== settings.siteUrl && (
            <Callout tone="danger" title="Site URL change">
              Existing OAuth redirect URIs, signed attachment URLs, passkeys (RP ID) and canonical links will
              break.{" "}
              <span className="font-mono">
                {settings.siteUrl} → {draft.siteUrl}
              </span>
            </Callout>
          )}
          {draft.hostMode === "allow_any" && settings.hostMode !== "allow_any" && (
            <Callout tone="danger" title="Allow any Host">
              Enables Host-header injection in password-reset emails and cache poisoning. Only use behind a
              trusted proxy.
            </Callout>
          )}
          <Field label='Type "CONFIRM" to continue'>
            <Input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
