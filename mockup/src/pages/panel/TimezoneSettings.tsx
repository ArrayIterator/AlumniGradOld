import { useState } from "react";
import { LuClock, LuGlobe } from "react-icons/lu";
import {
  Badge,
  Button,
  Callout,
  Card,
  Field,
  PageHeader,
  Segmented,
  Select,
  Switch,
} from "../../components/ui";
import { type LocaleSettings, useStore } from "../../lib/store";

/** IANA timezone option: identifier, standard-time UTC offset label and place. */
export interface TimezoneOption {
  id: string;
  offset: string;
  label: string;
}

/**
 * IANA timezone catalog (subset of the Phase 1 `src/shared/timezones.ts`
 * reference dataset). Offsets are standard-time labels; the live previews
 * below use `Intl.DateTimeFormat`, so daylight saving is applied correctly.
 */
export const IANA_TIMEZONES: TimezoneOption[] = [
  { id: "Asia/Jakarta", offset: "+07:00", label: "Jakarta, Indonesia (WIB)" },
  { id: "Asia/Makassar", offset: "+08:00", label: "Makassar, Indonesia (WITA)" },
  { id: "Asia/Jayapura", offset: "+09:00", label: "Jayapura, Indonesia (WIT)" },
  { id: "Asia/Singapore", offset: "+08:00", label: "Singapore" },
  { id: "Asia/Kuala_Lumpur", offset: "+08:00", label: "Kuala Lumpur, Malaysia" },
  { id: "Asia/Bangkok", offset: "+07:00", label: "Bangkok, Thailand" },
  { id: "Asia/Ho_Chi_Minh", offset: "+07:00", label: "Ho Chi Minh City, Vietnam" },
  { id: "Asia/Tokyo", offset: "+09:00", label: "Tokyo, Japan" },
  { id: "Asia/Shanghai", offset: "+08:00", label: "Shanghai, China" },
  { id: "Asia/Seoul", offset: "+09:00", label: "Seoul, South Korea" },
  { id: "Asia/Kolkata", offset: "+05:30", label: "Kolkata, India" },
  { id: "Asia/Dubai", offset: "+04:00", label: "Dubai, UAE" },
  { id: "Australia/Sydney", offset: "+10:00", label: "Sydney, Australia (+11:00 AEDT in summer)" },
  { id: "Pacific/Auckland", offset: "+12:00", label: "Auckland, New Zealand (+13:00 NZDT in summer)" },
  { id: "Europe/London", offset: "+00:00", label: "London, United Kingdom" },
  { id: "Europe/Paris", offset: "+01:00", label: "Paris, France" },
  { id: "Europe/Berlin", offset: "+01:00", label: "Berlin, Germany" },
  { id: "America/New_York", offset: "-05:00", label: "New York, United States" },
  { id: "America/Chicago", offset: "-06:00", label: "Chicago, United States" },
  { id: "America/Los_Angeles", offset: "-08:00", label: "Los Angeles, United States" },
  { id: "America/Sao_Paulo", offset: "-03:00", label: "São Paulo, Brazil" },
  { id: "UTC", offset: "+00:00", label: "Coordinated Universal Time" },
];

/** Fixed sample instant used by every preview (2026-12-15 11:05 UTC = 18:05 WIB). */
export const SAMPLE_INSTANT = "2026-12-15T11:05:00.000Z";

/** Short zone name for an instant, e.g. `WIB`, `GMT+8`, `EST`. */
export function timezoneShortName(timeZone: string, date: Date, locale = "en-GB"): string {
  const part = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "short" })
    .formatToParts(date)
    .find((p) => p.type === "timeZoneName");
  return part?.value ?? timeZone;
}

/**
 * Formats an ISO instant in a zone with its label, e.g.
 * `15 Dec 2026, 18:05 WIB` for `Asia/Jakarta`.
 */
export function formatZoned(iso: string, timeZone: string, locale = "en-GB"): string {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
    timeZoneName: "short",
  }).format(new Date(iso));
}

/** Strict ISO 8601 UTC rendering of an instant (`YYYY-MM-DDTHH:mm:ss.sssZ`). */
export function formatIsoUtc(iso: string): string {
  return new Date(iso).toISOString();
}

/**
 * Timezone & ISO settings: institutional `default_timezone`, `default_locale`,
 * `enabled_locales` and `locale_routing_mode`, plus a per-user timezone
 * override preview. Saving broadcasts `locale.switch` to other tabs.
 */
export function TimezoneSettingsPage() {
  const settings = useStore((s) => s.settings);
  const localeSettings = useStore((s) => s.localeSettings);
  const updateLocaleSettings = useStore((s) => s.updateLocaleSettings);
  const toast = useStore((s) => s.toast);
  const [draft, setDraft] = useState<LocaleSettings>(localeSettings);
  const set = (p: Partial<LocaleSettings>) => setDraft((d) => ({ ...d, ...p }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(localeSettings);
  const previewLocale =
    draft.defaultLocale === "en" ? "en-GB" : draft.defaultLocale === "id" ? "id-ID" : "en-GB";
  const now = new Date();
  const overrideTz = draft.userTimezoneOverride;
  const tzLabel = (id: string) => IANA_TIMEZONES.find((t) => t.id === id)?.label ?? id;

  const save = () => {
    updateLocaleSettings(draft);
    toast(`Locale & timezone saved · locale.switch → ${draft.defaultTimezone} / ${draft.defaultLocale}`);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Timezone & locale settings"
        description="Institutional defaults for dates, times and languages. All timestamps are stored and transmitted as ISO 8601 UTC; display converts to the resolved zone."
        actions={
          <>
            <Button variant="ghost" to={`/${settings.panelSlug}/settings`}>
              Back to Settings
            </Button>
            <Button onClick={save} disabled={!dirty}>
              Save changes
            </Button>
          </>
        }
      />
      {dirty && (
        <Callout tone="warning" title="Unsaved changes">
          Preview below already reflects your draft; save to apply it institution-wide.
        </Callout>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Institutional defaults">
          <div className="space-y-4">
            <Field
              label="Default timezone"
              hint="Used for every user/member without a personal override, and for public dates."
            >
              <Select
                value={draft.defaultTimezone}
                onChange={(e) => set({ defaultTimezone: e.target.value })}
              >
                {IANA_TIMEZONES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.id} · UTC{t.offset} — {t.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label="Default locale"
              hint="Fallback language when no locale prefix, cookie or header matches."
            >
              <Select value={draft.defaultLocale} onChange={(e) => set({ defaultLocale: e.target.value })}>
                {draft.enabledLocales.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Locale routing mode">
              <Segmented
                value={draft.localeRoutingMode}
                onChange={(localeRoutingMode) => set({ localeRoutingMode })}
                options={[
                  { value: "prefix_optional", label: "Prefix (optional)" },
                  { value: "cookie_header", label: "Cookie / header" },
                ]}
              />
            </Field>
            <p className="text-xs text-slate-500">
              {draft.localeRoutingMode === "prefix_optional"
                ? "URLs may carry a locale prefix, e.g. /en/articles/…. The default locale has no prefix."
                : "Locale is resolved from a cookie, then the Accept-Language header; URLs stay unprefixed."}
            </p>
          </div>
        </Card>

        <Card
          title={
            <span className="flex items-center gap-2">
              <LuGlobe /> Enabled locales
            </span>
          }
        >
          <div className="space-y-3">
            {draft.enabledLocales.map((code) => (
              <Switch
                key={code}
                checked
                disabled={code === draft.defaultLocale}
                onChange={() => set({ enabledLocales: draft.enabledLocales.filter((l) => l !== code) })}
                label={
                  <span className="font-mono">
                    {code} {code === draft.defaultLocale && <Badge tone="emerald">default</Badge>}
                  </span>
                }
                description={
                  code === draft.defaultLocale
                    ? "Default locale — pick another default before removing it."
                    : "Enabled for content, routing and the theme preview switcher."
                }
              />
            ))}
            <p className="text-xs text-slate-500">
              Add custom locales (ISO 639-1) on the{" "}
              <a className="text-brand-600 hover:underline" href={`/${settings.panelSlug}/translations`}>
                Translations
              </a>{" "}
              page.
            </p>
          </div>
        </Card>
      </div>

      <Card
        title={
          <span className="flex items-center gap-2">
            <LuClock /> Per-user timezone override — preview
          </span>
        }
      >
        <div className="space-y-4">
          <Field
            label="Your timezone (preview)"
            hint="Personal override for this account; blank means the institutional default applies."
          >
            <Select
              value={overrideTz ?? ""}
              onChange={(e) => set({ userTimezoneOverride: e.target.value || null })}
            >
              <option value="">Use institutional default ({draft.defaultTimezone})</option>
              {IANA_TIMEZONES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} · UTC{t.offset} — {t.label}
                </option>
              ))}
            </Select>
          </Field>
          <dl className="space-y-2 text-sm">
            <div className="flex flex-wrap justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
              <dt className="text-slate-500">Sample instant (stored)</dt>
              <dd className="font-mono">{formatIsoUtc(SAMPLE_INSTANT)}</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
              <dt className="text-slate-500">Institutional default ({draft.defaultTimezone})</dt>
              <dd className="font-medium">
                {formatZoned(SAMPLE_INSTANT, draft.defaultTimezone, previewLocale)}{" "}
                <span className="text-slate-500">({tzLabel(draft.defaultTimezone)})</span>
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
              <dt className="text-slate-500">Your override ({overrideTz ?? "none"})</dt>
              <dd className="font-medium">
                {overrideTz ? (
                  <>
                    {formatZoned(SAMPLE_INSTANT, overrideTz, previewLocale)}{" "}
                    <span className="text-slate-500">({tzLabel(overrideTz)})</span>
                  </>
                ) : (
                  "— uses the institutional default above"
                )}
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <dt className="text-slate-500">Right now</dt>
              <dd className="font-mono text-xs">
                {formatIsoUtc(now.toISOString())} →{" "}
                {formatZoned(now.toISOString(), overrideTz ?? draft.defaultTimezone, previewLocale)}
              </dd>
            </div>
          </dl>
          <Callout tone="info">
            Resolution: per-user <span className="font-mono">timezone</span> override → institutional{" "}
            <span className="font-mono">default_timezone</span>. Storage and wire format stay ISO 8601 UTC
            (`YYYY-MM-DDTHH:mm:ss.sssZ`); only the display converts, via{" "}
            <span className="font-mono">Intl.DateTimeFormat</span> with an explicit zone label (
            {timezoneShortName(draft.defaultTimezone, new Date(SAMPLE_INSTANT))} for the sample above).
          </Callout>
        </div>
      </Card>
    </div>
  );
}

export default TimezoneSettingsPage;
