import { useMemo, useRef, useState } from "react";
import {
  LuDownload,
  LuGlobe,
  LuLanguages,
  LuPlus,
  LuRotateCcw,
  LuScanLine,
  LuUpload,
  LuX,
} from "react-icons/lu";
import coreIdBundle from "../../../../locales/id.json";
import { localeFlag } from "../../../../src/shared/i18n";
import themeIdBundle from "../../../../themes/default/locales/id.json";
import {
  Badge,
  Button,
  Callout,
  Card,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Switch,
  Table,
  Tabs,
} from "../../components/ui";
import { themesList } from "../../lib/fixtures";
import { hasTranslationDefault } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { PARTIAL_SOURCES, TEMPLATE_SOURCES } from "../../lib/theme-engine";

/**
 * Seeded Indonesian values for scanned theme keys (`{{__}}` / `{{_n}}` /
 * `{{_x}}` calls found by "Scan Theme Strings"): the core + theme `id`
 * bundles are the source of truth, so a scanned row is never left with an
 * empty `id` when the bundle already translates the key.
 */
const ID_BUNDLE: Record<string, string> = {
  ...(coreIdBundle as Record<string, string>),
  ...(themeIdBundle as Record<string, string>),
};

/**
 * One translatable string. `sourceKey` is the English source string (the
 * singular form for `{{_n}}`); `id` / `en` are the seeded bundle values and
 * DB overrides in the store win over them at render time.
 */
export interface TranslationEntry {
  sourceKey: string;
  context: string;
  template: string;
  domain: "theme" | "core";
  helper: "__" | "_n" | "_x";
  id: string;
  en: string;
  note?: string;
}

/**
 * Curated catalog of the strings the bundled `default` theme actually
 * renders. The theme still hardcodes these strings (no `{{__}}` calls yet —
 * see {@link scanThemeStrings}), so this list mirrors them verbatim from
 * `themes/default/*.hbs` and `partials/*.hbs`, ready to be wrapped in
 * `{{__}}` / `{{_n}}` / `{{_x}}` in Phase 1. A few rows are deliberately
 * left untranslated so the Untranslated filter has something to show.
 */
export const SEED_TRANSLATIONS: TranslationEntry[] = [
  {
    sourceKey: "Stay connected to {site} — wherever your career takes you.",
    context: "Hero heading",
    template: "index.hbs",
    domain: "theme",
    helper: "__",
    id: "Tetap terhubung dengan {site} — ke mana pun karier membawamu.",
    en: "Stay connected to {site} — wherever your career takes you.",
  },
  {
    sourceKey:
      "Find classmates, mentor students, join chapter events and give back to the next generation of engineers.",
    context: "Hero lead",
    template: "index.hbs",
    domain: "theme",
    helper: "__",
    id: "Temukan teman seangkatan, bimbing mahasiswa, ikuti acara chapter, dan berkontribusi untuk generasi insinyur berikutnya.",
    en: "Find classmates, mentor students, join chapter events and give back to the next generation of engineers.",
  },
  {
    sourceKey: "Register as member",
    context: "Call to action",
    template: "index.hbs",
    domain: "theme",
    helper: "__",
    id: "Daftar sebagai anggota",
    en: "Register as member",
  },
  {
    sourceKey: "Browse events",
    context: "Hero secondary action",
    template: "index.hbs",
    domain: "theme",
    helper: "__",
    id: "Jelajahi acara",
    en: "Browse events",
  },
  {
    sourceKey: "Announcements",
    context: "Section heading",
    template: "index.hbs",
    domain: "theme",
    helper: "__",
    id: "Pengumuman",
    en: "Announcements",
  },
  {
    sourceKey: "View all",
    context: "Section link",
    template: "index.hbs",
    domain: "theme",
    helper: "__",
    id: "Lihat semua",
    en: "View all",
  },
  {
    sourceKey: "Latest stories",
    context: "Section heading",
    template: "index.hbs",
    domain: "theme",
    helper: "__",
    id: "Cerita terbaru",
    en: "Latest stories",
  },
  {
    sourceKey: "Upcoming events",
    context: "Section heading",
    template: "index.hbs",
    domain: "theme",
    helper: "__",
    id: "Acara mendatang",
    en: "Upcoming events",
  },
  {
    sourceKey: "All events",
    context: "Section link",
    template: "index.hbs",
    domain: "theme",
    helper: "__",
    id: "Semua acara",
    en: "All events",
  },
  {
    sourceKey: "Member login",
    context: "Header action",
    template: "partials/header.hbs",
    domain: "theme",
    helper: "__",
    id: "Masuk anggota",
    en: "Member login",
  },
  {
    sourceKey: "Join",
    context: "Header action (verb)",
    template: "partials/header.hbs",
    domain: "theme",
    helper: "__",
    id: "Gabung",
    en: "Join",
  },
  {
    sourceKey: "Search…",
    context: "Search input placeholder",
    template: "partials/header.hbs",
    domain: "theme",
    helper: "__",
    id: "Cari…",
    en: "Search…",
  },
  {
    sourceKey: "Explore",
    context: "Footer column heading",
    template: "partials/footer.hbs",
    domain: "theme",
    helper: "__",
    id: "Jelajahi",
    en: "Explore",
  },
  {
    sourceKey: "Alumni & staff sign-in",
    context: "Footer link",
    template: "partials/footer.hbs",
    domain: "theme",
    helper: "__",
    id: "Masuk alumni & staf",
    en: "Alumni & staff sign-in",
  },
  {
    sourceKey: "Related stories",
    context: "Section heading",
    template: "post.hbs",
    domain: "theme",
    helper: "__",
    id: "Cerita terkait",
    en: "Related stories",
  },
  {
    sourceKey: "{count} result for “{query}”",
    context: "Search results count",
    template: "search.hbs",
    domain: "theme",
    helper: "_n",
    id: "{count} hasil untuk “{query}”",
    en: "{count} result for “{query}”",
    note: "Plural: {count} results for “{query}”",
  },
  {
    sourceKey: "Search stories, pages, events…",
    context: "Search input placeholder",
    template: "search.hbs",
    domain: "theme",
    helper: "__",
    id: "Cari cerita, halaman, acara…",
    en: "Search stories, pages, events…",
  },
  {
    sourceKey: "Page not found",
    context: "404 heading",
    template: "404.hbs",
    domain: "theme",
    helper: "__",
    id: "Halaman tidak ditemukan",
    en: "Page not found",
  },
  {
    sourceKey: "Back to home",
    context: "404 action",
    template: "404.hbs",
    domain: "theme",
    helper: "__",
    id: "Kembali ke beranda",
    en: "Back to home",
  },
  {
    sourceKey: "We'll be right back",
    context: "Maintenance heading",
    template: "maintenance.hbs",
    domain: "theme",
    helper: "__",
    id: "Kami segera kembali",
    en: "We'll be right back",
  },
  {
    sourceKey: "No upcoming events yet. Check back soon.",
    context: "Empty events state",
    template: "events.hbs",
    domain: "theme",
    helper: "__",
    id: "Belum ada acara mendatang. Silakan kembali lagi.",
    en: "No upcoming events yet. Check back soon.",
  },
  {
    sourceKey: "Free",
    context: "Ticket price label",
    template: "events.hbs",
    domain: "theme",
    helper: "__",
    id: "Gratis",
    en: "Free",
  },
  {
    sourceKey: "Welcome back, {name}",
    context: "Dashboard greeting",
    template: "core",
    domain: "core",
    helper: "__",
    id: "Selamat datang kembali, {name}",
    en: "Welcome back, {name}",
  },
  {
    sourceKey: "{count} alumnus",
    context: "Plural count",
    template: "core",
    domain: "core",
    helper: "_n",
    id: "{count} alumnus",
    en: "{count} alumnus",
    note: "Plural: {count} alumni",
  },
  {
    sourceKey: "Post",
    context: "verb",
    template: "core",
    domain: "core",
    helper: "_x",
    id: "Terbitkan",
    en: "Post",
  },
  {
    sourceKey: "Member portal",
    context: "Portal navigation",
    template: "core",
    domain: "core",
    helper: "__",
    id: "Portal anggota",
    en: "Member portal",
  },
];

export interface ScannedKey {
  helper: "__" | "_n" | "_x";
  sourceKey: string;
  context: string;
  plural?: string;
  template: string;
}

const GETTEXT_RE = /\{\{\s*(__|_n|_x)\s+"((?:[^"\\]|\\.)*)"(?:\s+"((?:[^"\\]|\\.)*)")?/g;

/**
 * Extracts `{{__}}` / `{{_n}}` / `{{_x}}` keys from the bundled theme
 * templates and partials (`TEMPLATE_SOURCES` + `PARTIAL_SOURCES` in
 * `theme-engine.ts` — the same sources the public preview renders). The bundled
 * `default` theme wraps its strings in `{{__}}` / `{{_n}}` / `{{_x}}`, so a scan
 * finds every translatable key; keys still hardcoded in a template are covered
 * by the curated catalog below.
 */
export function scanThemeStrings(): ScannedKey[] {
  const found: ScannedKey[] = [];
  for (const [template, source] of Object.entries({ ...TEMPLATE_SOURCES, ...PARTIAL_SOURCES })) {
    GETTEXT_RE.lastIndex = 0;
    let m: RegExpExecArray | null = GETTEXT_RE.exec(source);
    while (m !== null) {
      const helper = m[1] as ScannedKey["helper"];
      const entry: ScannedKey = {
        helper,
        sourceKey: m[2] ?? "",
        context: helper === "_x" ? (m[3] ?? "") : "",
        template: `${template}.hbs`,
      };
      // `plural` is optional on ScannedKey and must be omitted (not `undefined`)
      // under `exactOptionalPropertyTypes`.
      if (helper === "_n" && m[3] !== undefined) entry.plural = m[3];
      found.push(entry);
      m = GETTEXT_RE.exec(source);
    }
  }
  return found;
}

type TranslationStatus = "Translated" | "Untranslated" | "Overridden";

function statusOf(
  e: TranslationEntry,
  overrides: Record<string, Partial<Record<string, string>>>,
): TranslationStatus {
  const o = overrides[e.sourceKey];
  if (o && (o.id !== undefined || o.en !== undefined)) return "Overridden";
  return e.id.trim() !== "" && e.en.trim() !== "" ? "Translated" : "Untranslated";
}

const STATUS_TONE = { Translated: "emerald", Untranslated: "amber", Overridden: "sky" } as const;

/**
 * Appearance → Theme Translations & System i18n: locale manager, theme
 * string scanner, inline translation editor and JSON import/export.
 * Edits are saved as DB overrides and broadcast as `translation.save`.
 */
export function TranslationsPage() {
  const settings = useStore((s) => s.settings);
  const localeSettings = useStore((s) => s.localeSettings);
  const updateLocaleSettings = useStore((s) => s.updateLocaleSettings);
  const overrides = useStore((s) => s.translationOverrides);
  const saveTranslation = useStore((s) => s.saveTranslation);
  const resetTranslation = useStore((s) => s.resetTranslation);
  const resetAllTranslations = useStore((s) => s.resetAllTranslations);
  const toast = useStore((s) => s.toast);
  const slug = settings.panelSlug;

  const [filter, setFilter] = useState<"all" | "untranslated" | "overridden">("all");
  const [domain, setDomain] = useState<"all" | "theme" | "core">("all");
  const [selectedTheme, setSelectedTheme] = useState(settings.activeTheme);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [q, setQ] = useState("");
  const [scanned, setScanned] = useState<TranslationEntry[]>([]);
  const [scanInfo, setScanInfo] = useState<{ at: string; templates: number; found: number } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Partial<Record<"id" | "en", string>>>>({});
  const [newLocale, setNewLocale] = useState("");
  const [localeError, setLocaleError] = useState<string | null>(null);
  const [ioLocale, setIoLocale] = useState<"id" | "en">("id");
  const [systemWide, setSystemWide] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);

  const catalog = useMemo(() => [...SEED_TRANSLATIONS, ...scanned], [scanned]);
  const effective = (e: TranslationEntry, locale: "id" | "en") =>
    drafts[e.sourceKey]?.[locale] ?? overrides[e.sourceKey]?.[locale] ?? e[locale];

  const counts = useMemo(() => {
    let untranslated = 0;
    let overridden = 0;
    for (const e of catalog) {
      const s = statusOf(e, overrides);
      if (s === "Untranslated") untranslated += 1;
      if (s === "Overridden") overridden += 1;
    }
    return { all: catalog.length, untranslated, overridden };
  }, [catalog, overrides]);

  const rows = useMemo(
    () =>
      catalog.filter((e) => {
        if (domain !== "all" && e.domain !== domain) return false;
        if (filter !== "all" && statusOf(e, overrides).toLowerCase() !== filter) return false;
        if (!q) return true;
        const hay = `${e.sourceKey} ${e.context} ${e.template} ${e.note ?? ""}`.toLowerCase();
        return hay.includes(q.toLowerCase());
      }),
    [catalog, domain, filter, overrides, q],
  );
  const themeRows = useMemo(() => catalog.filter((e) => e.domain === "theme"), [catalog]);
  const systemRows = useMemo(() => catalog.filter((e) => e.domain === "core"), [catalog]);

  const commit = (e: TranslationEntry, locale: "id" | "en", value: string) => {
    const current = overrides[e.sourceKey]?.[locale] ?? e[locale];
    setDrafts((d) => ({ ...d, [e.sourceKey]: { ...d[e.sourceKey], [locale]: undefined } }));
    if (value !== current) {
      saveTranslation(e.sourceKey, locale, value);
      if (systemWide) {
        // Overrides are keyed by source key, so one save already applies
        // system-wide; make it explicit by saving the same value for every
        // catalog entry sharing this source key across domains.
        for (const other of catalog) {
          if (other.sourceKey === e.sourceKey && other !== e) {
            saveTranslation(other.sourceKey, locale, value);
          }
        }
        toast(
          `Translation saved system-wide · translation.save · ${locale} · ${e.sourceKey.slice(0, 40)}`,
          "info",
        );
      } else {
        toast(`Translation saved · translation.save · ${locale} · ${e.sourceKey.slice(0, 40)}`, "info");
      }
    }
  };

  const runScan = () => {
    const found = scanThemeStrings();
    const fresh = found
      .filter(
        (f) =>
          ![...SEED_TRANSLATIONS, ...scanned].some(
            (e) => e.sourceKey === f.sourceKey && e.context === f.context,
          ),
      )
      .map(
        (f): TranslationEntry => ({
          sourceKey: f.sourceKey,
          context: f.context || "—",
          template: f.template,
          domain: "theme",
          helper: f.helper,
          id: ID_BUNDLE[f.sourceKey] ?? "",
          en: f.sourceKey,
          // `note` is optional on TranslationEntry and must be omitted (not
          // `undefined`) under `exactOptionalPropertyTypes`.
          ...(f.plural ? { note: `Plural: ${f.plural}` } : {}),
        }),
      );
    setScanned((prev) => [...prev, ...fresh]);
    setScanInfo({
      at: new Date().toISOString(),
      templates: Object.keys(TEMPLATE_SOURCES).length + Object.keys(PARTIAL_SOURCES).length,
      found: found.length,
    });
    toast(
      found.length === 0
        ? `Scanned ${Object.keys(TEMPLATE_SOURCES).length} theme templates · 0 gettext calls found`
        : `Scan found ${found.length} gettext keys · ${fresh.length} new · RPC translation.scan`,
      "info",
    );
  };

  /** Parses a minimal gettext `.po` file into source-key → translation pairs. */
  const parsePo = (text: string): Record<string, string> => {
    const entries: Record<string, string> = {};
    const unescapePo = (s: string) => s.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    const blocks = text.split(/\n\s*\n/);
    for (const block of blocks) {
      const idMatch = /msgid\s+"((?:[^"\\]|\\.)*)"/.exec(block);
      const strMatch = /msgstr\s+"((?:[^"\\]|\\.)*)"/.exec(block);
      if (idMatch?.[1] && strMatch?.[1] !== undefined && idMatch[1] !== "")
        entries[unescapePo(idMatch[1])] = unescapePo(strMatch[1]);
    }
    return entries;
  };

  /** Serializes the catalog for one locale as gettext `.po` text. */
  const exportPo = () => {
    const lines = [
      'msgid ""',
      'msgstr ""',
      '"Content-Type: text/plain; charset=UTF-8\\n"',
      `"Language: ${ioLocale}\\n"`,
      `"X-Domain: ${domain === "all" ? "alumnigrad" : domain}\\n"`,
      "",
    ];
    for (const e of catalog) {
      if (domain !== "all" && e.domain !== domain) continue;
      const value = effective(e, ioLocale);
      lines.push(
        `#: ${e.template}`,
        `msgctxt "${e.context}"`,
        `msgid "${e.sourceKey.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`,
        `msgstr "${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`,
        "",
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `translations-${ioLocale}.po`;
    a.click();
    URL.revokeObjectURL(url);
    toast(`Exported ${ioLocale} strings to translations-${ioLocale}.po`, "info");
  };

  const addLocale = () => {
    const code = newLocale.trim().toLowerCase();
    if (!/^[a-z]{2}$/.test(code)) {
      setLocaleError("Use an ISO 639-1 two-letter code, e.g. jw.");
      return;
    }
    if (localeSettings.enabledLocales.includes(code)) {
      setLocaleError(`Locale ${code} is already enabled.`);
      return;
    }
    updateLocaleSettings({ enabledLocales: [...localeSettings.enabledLocales, code] });
    setNewLocale("");
    setLocaleError(null);
    toast(`Locale ${code} added · enabled_locales updated · locale.switch`);
  };

  const removeLocale = (code: string) => {
    updateLocaleSettings({ enabledLocales: localeSettings.enabledLocales.filter((l) => l !== code) });
    toast(`Locale ${code} removed`, "info");
  };

  const exportJson = () => {
    const payload = {
      domain: "alumnigrad",
      locale: ioLocale,
      exported_at: new Date().toISOString(),
      translations: Object.fromEntries(catalog.map((e) => [e.sourceKey, effective(e, ioLocale)])),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `translations-${ioLocale}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast(`Exported ${catalog.length} ${ioLocale} strings to translations-${ioLocale}.json`, "info");
  };

  const onImportFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result);
        const record = file.name.endsWith(".po")
          ? parsePo(text)
          : ((JSON.parse(text) as { translations?: Record<string, string> }).translations ??
            (JSON.parse(text) as Record<string, string>));
        if (typeof record !== "object" || record === null) throw new Error("not an object");
        const entries = Object.entries(record).filter(([, v]) => typeof v === "string");
        if (!entries.length) throw new Error("no string translations found");
        entries.forEach(([k, v]) => {
          saveTranslation(k, ioLocale, v as string);
        });
        toast(`Imported ${entries.length} ${ioLocale} translations · translation.save`);
      } catch {
        toast("Import failed: file is not a translations JSON or .po object", "danger");
      }
    };
    reader.readAsText(file);
  };

  const editCell = (e: TranslationEntry, locale: "id" | "en") => (
    <Input
      value={effective(e, locale)}
      onChange={(ev) =>
        setDrafts((d) => ({ ...d, [e.sourceKey]: { ...d[e.sourceKey], [locale]: ev.target.value } }))
      }
      onBlur={(ev) => commit(e, locale, ev.target.value)}
      onKeyDown={(ev) => {
        if (ev.key === "Enter") (ev.target as HTMLInputElement).blur();
      }}
      className="h-8 font-mono text-xs"
      aria-label={`${locale} translation for ${e.sourceKey}`}
    />
  );

  return (
    <div className="space-y-4">
      <PageHeader
        title="Translations"
        description="Localization → Translations. Manage locales, scan theme strings and edit translations inline — saved as database overrides. English can be overridden too."
        actions={
          <>
            <Button variant="outline" icon={<LuScanLine />} onClick={runScan}>
              Scan Theme Strings
            </Button>
            <Button variant="outline" icon={<LuUpload />} onClick={() => fileRef.current?.click()}>
              Import .json/.po
            </Button>
            <Button variant="outline" icon={<LuDownload />} onClick={exportJson}>
              Export .json
            </Button>
            <Button variant="outline" icon={<LuDownload />} onClick={exportPo}>
              Export .po
            </Button>
            <Button
              variant="outline"
              icon={<LuRotateCcw />}
              disabled={Object.keys(overrides).length === 0}
              onClick={() => setConfirmResetAll(true)}
            >
              Reset All
            </Button>
            <Button variant="outline" to={`/${slug}/timezone`}>
              Timezone settings
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,.po,application/json,text/plain"
              className="hidden"
              onChange={(ev) => {
                onImportFile(ev.target.files?.[0]);
                ev.target.value = "";
              }}
            />
          </>
        }
      />
      <Callout tone="info" title="Resolution order">
        Database admin overrides (this page) → active theme bundle (`themes/{"{activeTheme}"}/locales/
        {"<locale>"}.json`) → core system bundle (`locales/{"<locale>"}.json`) → default locale → raw source
        key. Edits here are overrides: they win over every bundle and are broadcast to other tabs as
        `translation.save`.
      </Callout>
      {scanInfo && (
        <Callout tone="info" title="Last scan">
          {scanInfo.templates} templates scanned at {new Date(scanInfo.at).toLocaleString("en-GB")} ·{" "}
          {scanInfo.found} gettext (`{"{{__}} / {{_n}} / {{_x}} "}`) calls found
          {scanInfo.found === 0 && " — no gettext calls were found in the bundled templates."}
        </Callout>
      )}

      <Card
        title={
          <span className="flex items-center gap-2">
            <LuGlobe /> Locales
          </span>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {localeSettings.enabledLocales.map((code) => {
              const isDefault = code === localeSettings.defaultLocale;
              return (
                <span
                  key={code}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm dark:border-slate-700"
                >
                  <span className="text-lg leading-none" aria-hidden="true">
                    {localeFlag(code)}
                  </span>
                  <span className="font-mono font-semibold">{code}</span>
                  {isDefault ? (
                    <Badge tone="emerald">default</Badge>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          updateLocaleSettings({ defaultLocale: code });
                          toast(`Default locale is now ${code} · locale.switch`);
                        }}
                      >
                        Make default
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Remove locale ${code}`}
                        onClick={() => removeLocale(code)}
                      >
                        <LuX />
                      </Button>
                    </>
                  )}
                </span>
              );
            })}
          </div>
          <div className="flex max-w-md items-start gap-2">
            <Field label="Add custom locale" hint="ISO 639-1 two-letter code." error={localeError}>
              <Input
                value={newLocale}
                onChange={(e) => setNewLocale(e.target.value)}
                placeholder="e.g. jw"
                className="font-mono"
                maxLength={2}
              />
            </Field>
            <Button icon={<LuPlus />} onClick={addLocale} className="mt-6">
              Add locale
            </Button>
          </div>
          <p className="text-xs text-slate-500">
            The default locale cannot be removed. Removing a locale keeps its saved overrides; re-adding it
            restores them.
          </p>
        </div>
      </Card>

      <div className="flex flex-wrap items-end gap-3">
        <Tabs
          value={domain}
          onChange={(id) => setDomain(id as typeof domain)}
          items={[
            { id: "all", label: "System + Theme", count: counts.all },
            { id: "core", label: "System i18n", count: systemRows.length },
            { id: "theme", label: "Theme Translations", count: themeRows.length },
          ]}
        />
        <Tabs
          value={filter}
          onChange={(id) => setFilter(id as typeof filter)}
          items={[
            { id: "all", label: "All", count: counts.all },
            { id: "untranslated", label: "Untranslated", count: counts.untranslated },
            { id: "overridden", label: "Overridden", count: counts.overridden },
          ]}
        />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Filter by source key, context or template…"
          className="h-9 max-w-sm"
        />
        <Switch
          checked={systemWide}
          onChange={setSystemWide}
          label="Translate system wide"
          description="On: a save applies to every theme and page (DB overrides win over all bundles). Off: save affects only this key."
        />
        <Field label="Import / export locale">
          <Select
            value={ioLocale}
            onChange={(e) => setIoLocale(e.target.value as "id" | "en")}
            className="h-9 w-24"
          >
            <option value="id">{localeFlag("id")} id</option>
            <option value="en">{localeFlag("en")} en</option>
          </Select>
        </Field>
      </div>

      <Card title="Translation keys">
        <Table
          rows={rows}
          rowKey={(e) => `${e.domain}:${e.sourceKey}:${e.context}`}
          empty={<p className="p-4 text-sm text-slate-500">No keys match this filter.</p>}
          columns={[
            {
              key: "k",
              header: "Source key",
              cell: (e) => (
                <div className="max-w-md">
                  <p className="font-mono text-xs font-medium break-words">{e.sourceKey}</p>
                  <p className="text-xs text-slate-500">
                    {e.context} · {e.template} ·{" "}
                    <span className="font-mono">
                      {e.helper === "__" ? "{{__}}" : e.helper === "_n" ? "{{_n}}" : "{{_x}}"}
                    </span>
                    {e.note ? ` · ${e.note}` : ""}
                  </p>
                </div>
              ),
            },
            {
              key: "d",
              header: "Domain",
              cell: (e) => <Badge tone={e.domain === "theme" ? "brand" : "slate"}>{e.domain}</Badge>,
            },
            {
              key: "id",
              header: `${localeFlag("id")} Bahasa Indonesia (id)`,
              cell: (e) => editCell(e, "id"),
            },
            { key: "en", header: `${localeFlag("en")} English (en)`, cell: (e) => editCell(e, "en") },
            {
              key: "s",
              header: "Status",
              cell: (e) => <Badge tone={STATUS_TONE[statusOf(e, overrides)]}>{statusOf(e, overrides)}</Badge>,
            },
            {
              key: "r",
              header: "Reset",
              cell: (e) => {
                const overridden = statusOf(e, overrides) === "Overridden";
                const hasDefault = hasTranslationDefault(e);
                return (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<LuRotateCcw />}
                    disabled={!overridden || !hasDefault}
                    title={
                      !overridden
                        ? "No override to reset"
                        : !hasDefault
                          ? "No bundle default to reset to"
                          : "Delete the override and fall back to the bundle default"
                    }
                    onClick={() => {
                      resetTranslation(e.sourceKey);
                      setDrafts((d) => {
                        const { [e.sourceKey]: _dropped, ...rest } = d;
                        return rest;
                      });
                      toast(`Override reset · ${e.sourceKey.slice(0, 40)} · back to bundle default`, "info");
                    }}
                  >
                    Reset
                  </Button>
                );
              },
            },
          ]}
        />
        <p className="mt-3 text-xs text-slate-500">
          Click a value to edit it inline — saving on blur (Enter) stores a database override and broadcasts{" "}
          <span className="font-mono">translation.save</span> to other tabs. Empty values count as
          untranslated. English (<span className="font-mono">en</span>) is editable too: saving an{" "}
          <span className="font-mono">en</span> value overrides the English source string itself, so the
          default language can be reworded without touching the templates. Reset deletes the override (never
          the key) so the row renders from its bundle default again; Reset All in the header clears every
          override at once.
        </p>
      </Card>

      <Card
        title={
          <span className="flex items-center gap-2">
            <LuLanguages /> Theme Translations — {selectedTheme}
          </span>
        }
      >
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <Field label="Theme">
            <Select
              value={selectedTheme}
              onChange={(e) => setSelectedTheme(e.target.value)}
              className="h-9 w-56"
            >
              {themesList.map((t) => (
                <option key={t.slug} value={t.slug}>
                  {t.name} ({t.slug})
                </option>
              ))}
            </Select>
          </Field>
          <p className="max-w-xl text-sm text-slate-500">
            Keys from the {selectedTheme} theme bundle (`themes/{selectedTheme}/locales/
            {"<locale>"}.json`). Values below already include any database overrides from the table above.
            {selectedTheme !== "default" &&
              " Only the bundled default theme ships its template sources in this mockup, so Scan Theme Strings covers default; other themes are managed from their own bundles."}
          </p>
        </div>
        <Table
          rows={themeRows}
          rowKey={(e) => `theme:${e.sourceKey}:${e.context}`}
          columns={[
            {
              key: "t",
              header: "Template",
              cell: (e) => <span className="font-mono text-xs">{e.template}</span>,
            },
            {
              key: "k",
              header: "Source key",
              cell: (e) => <span className="font-mono text-xs break-words">{e.sourceKey}</span>,
            },
            {
              key: "id",
              header: `${localeFlag("id")} id`,
              cell: (e) => <span className="text-xs">{effective(e, "id") || "—"}</span>,
            },
            {
              key: "en",
              header: `${localeFlag("en")} en`,
              cell: (e) => <span className="text-xs">{effective(e, "en") || "—"}</span>,
            },
            {
              key: "s",
              header: "Status",
              cell: (e) => <Badge tone={STATUS_TONE[statusOf(e, overrides)]}>{statusOf(e, overrides)}</Badge>,
            },
          ]}
        />
      </Card>
      <Modal
        open={confirmResetAll}
        onClose={() => setConfirmResetAll(false)}
        title="Reset all translation overrides?"
        description="Every database override is deleted and all keys fall back to their bundle defaults. Keys themselves are never deleted."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmResetAll(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                resetAllTranslations();
                setDrafts({});
                setConfirmResetAll(false);
                toast("All translation overrides reset · translation.reset", "info");
              }}
            >
              Reset all
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">
          {Object.keys(overrides).length} key(s) currently have overrides.
        </p>
      </Modal>
    </div>
  );
}

export default TranslationsPage;
