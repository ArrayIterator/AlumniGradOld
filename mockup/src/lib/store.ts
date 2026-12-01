import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  DEFAULT_MODULES,
  DEFAULT_SETTINGS,
  type ModuleKey,
  type Settings,
} from "../../../src/shared/settings";
import {
  type Article,
  articles as articleFixtures,
  type McpDeclaration,
  type MediaItem,
  mcpDeclarations,
  media as mediaFixtures,
  type SupportTicket,
  supportTickets as supportFixtures,
} from "./fixtures";
import { resetTranslation as resetTranslationOverrides } from "./i18n";
import type { ColorScheme, ThemePolicy } from "./policy";
import { resolveSchemePolicy } from "./policy";

export type { ModuleKey, Settings } from "../../../src/shared/settings";
export type { ColorScheme, ThemePolicy } from "./policy";

/** Envelope broadcast between tabs; `cmd` doubles as the RPC topic. */
export interface SyncEnvelope {
  state: "fetch" | "update" | "invalidate" | "error";
  cmd: string;
  type: "request" | "response" | "event";
  payload: unknown;
}

export interface Toast {
  id: number;
  tone: "success" | "info" | "warning" | "danger";
  message: string;
}

/** Locale routing mode (`locale_routing_mode` in the Phase 1 settings contract). */
export type LocaleRoutingMode = "prefix_optional" | "cookie_header";

/**
 * Institutional locale & timezone preferences. Mirrors the shared `Settings`
 * contract (`defaultTimezone`, `defaultLocale`, `enabledLocales`,
 * `localeRoutingMode` in `src/shared/settings.ts`, persisted as
 * `default_timezone`, `default_locale`, `enabled_locales` and
 * `locale_routing_mode` settings rows); the mockup keeps a separate copy so the
 * Timezone page can draft changes before they are saved to `Settings`.
 */
export interface LocaleSettings {
  defaultTimezone: string;
  defaultLocale: string;
  enabledLocales: string[];
  localeRoutingMode: LocaleRoutingMode;
  /** Per-user override; `null` means "use the institutional default". */
  userTimezoneOverride: string | null;
}

export const DEFAULT_LOCALE_SETTINGS: LocaleSettings = {
  defaultTimezone: "Asia/Jakarta",
  defaultLocale: "id",
  enabledLocales: ["id", "en"],
  localeRoutingMode: "prefix_optional",
  userTimezoneOverride: null,
};

/** DB translation overrides: `overrides[sourceKey][locale] = translated string`. */
export type TranslationOverrides = Record<string, Partial<Record<string, string>>>;

interface MockupState {
  settings: Settings;
  localeSettings: LocaleSettings;
  translationOverrides: TranslationOverrides;
  colorScheme: ColorScheme;
  modules: Record<ModuleKey, boolean>;
  sidebarCollapsed: boolean;
  articles: Article[];
  media: MediaItem[];
  supportTickets: SupportTicket[];
  mcpDeclarations: McpDeclaration[];
  toasts: Toast[];
  updateSettings: (patch: Partial<Settings>) => void;
  updateLocaleSettings: (patch: Partial<LocaleSettings>) => void;
  saveTranslation: (sourceKey: string, locale: string, value: string) => void;
  /**
   * Deletes a row's DB override(s) so it renders from its bundle default again.
   * The key itself is never deleted. `locale` narrows the reset to one locale.
   */
  resetTranslation: (sourceKey: string, locale?: string) => void;
  /** Deletes every DB translation override; all keys fall back to bundle defaults. */
  resetAllTranslations: () => void;
  setColorScheme: (scheme: ColorScheme) => void;
  toggleModule: (key: ModuleKey) => void;
  toggleSidebar: () => void;
  saveArticle: (article: Article) => void;
  addMedia: (item: MediaItem) => void;
  updateMedia: (id: string, patch: Partial<MediaItem>) => void;
  removeMedia: (id: string) => void;
  updateTicket: (id: string, patch: Partial<SupportTicket>) => void;
  saveDeclaration: (decl: McpDeclaration) => void;
  toast: (message: string, tone?: Toast["tone"]) => void;
  dismissToast: (id: number) => void;
  reset: () => void;
}

export { DEFAULT_SETTINGS };

/**
 * `BUILD_ID` is injected by `Bun.build` `define` in the browser bundle; outside a
 * build (tests, SSR) it is undeclared, so fall back to a stable dev id instead
 * of throwing at module load.
 */
const BUILD_ID_VALUE = typeof BUILD_ID === "string" ? BUILD_ID : "dev";

const channel =
  typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(`alumnigrad:${BUILD_ID_VALUE}`) : null;

function broadcast(cmd: string, payload: unknown): void {
  const msg: SyncEnvelope = { state: "update", cmd, type: "event", payload };
  channel?.postMessage(msg);
}

let toastSeq = 0;

/** Single source of truth for the mockup, persisted to localStorage. */
export const useStore = create<MockupState>()(
  persist(
    (set, get) => ({
      settings: DEFAULT_SETTINGS,
      localeSettings: DEFAULT_LOCALE_SETTINGS,
      translationOverrides: {},
      colorScheme: "system",
      modules: DEFAULT_MODULES,
      sidebarCollapsed: false,
      articles: articleFixtures,
      media: mediaFixtures,
      supportTickets: supportFixtures,
      mcpDeclarations,
      toasts: [],
      updateSettings: (patch) => {
        set({ settings: { ...get().settings, ...patch } });
        broadcast("settings.update", patch);
      },
      updateLocaleSettings: (patch) => {
        const localeSettings = { ...get().localeSettings, ...patch };
        // Keep the shared Settings contract in sync: default_locale mirrors siteLanguage.
        const settings =
          patch.defaultLocale !== undefined
            ? { ...get().settings, siteLanguage: patch.defaultLocale }
            : get().settings;
        set({ localeSettings, settings });
        broadcast("locale.switch", localeSettings);
      },
      saveTranslation: (sourceKey, locale, value) => {
        const prev = get().translationOverrides[sourceKey] ?? {};
        set({
          translationOverrides: {
            ...get().translationOverrides,
            [sourceKey]: { ...prev, [locale]: value },
          },
        });
        broadcast("translation.save", { sourceKey, locale, value });
      },
      resetTranslation: (sourceKey, locale) => {
        set({
          translationOverrides: resetTranslationOverrides(get().translationOverrides, sourceKey, locale),
        });
        broadcast("translation.reset", { sourceKey, locale: locale ?? null });
      },
      resetAllTranslations: () => {
        set({ translationOverrides: {} });
        broadcast("translation.reset", { all: true });
      },
      setColorScheme: (colorScheme) => {
        set({ colorScheme });
        broadcast("user.preferences", { colorScheme });
      },
      toggleModule: (key) => {
        const modules = { ...get().modules, [key]: !get().modules[key] };
        set({ modules });
        broadcast("module.toggle", { key, enabled: modules[key] });
      },
      toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      saveArticle: (article) => {
        const exists = get().articles.some((a) => a.id === article.id);
        set({
          articles: exists
            ? get().articles.map((a) => (a.id === article.id ? article : a))
            : [article, ...get().articles],
        });
        broadcast("article.save", { id: article.id });
      },
      addMedia: (item) => {
        set({ media: [item, ...get().media] });
        broadcast("media.list", { invalidate: true });
      },
      updateMedia: (id, patch) =>
        set({ media: get().media.map((m) => (m.id === id ? { ...m, ...patch } : m)) }),
      removeMedia: (id) => set({ media: get().media.filter((m) => m.id !== id) }),
      updateTicket: (id, patch) => {
        set({ supportTickets: get().supportTickets.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
        broadcast("support.update", { id });
      },
      saveDeclaration: (decl) => {
        const exists = get().mcpDeclarations.some((d) => d.id === decl.id);
        set({
          mcpDeclarations: exists
            ? get().mcpDeclarations.map((d) => (d.id === decl.id ? decl : d))
            : [...get().mcpDeclarations, decl],
        });
      },
      toast: (message, tone = "success") => {
        const id = ++toastSeq;
        set({ toasts: [...get().toasts, { id, tone, message }] });
        setTimeout(() => get().dismissToast(id), 3500);
      },
      dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
      reset: () => {
        set({
          settings: DEFAULT_SETTINGS,
          colorScheme: "system",
          modules: DEFAULT_MODULES,
          articles: articleFixtures,
          media: mediaFixtures,
          supportTickets: supportFixtures,
          mcpDeclarations,
        });
        broadcast("settings.update", DEFAULT_SETTINGS);
      },
    }),
    {
      name: "alumnigrad.mockup",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        settings: s.settings,
        colorScheme: s.colorScheme,
        modules: s.modules,
        sidebarCollapsed: s.sidebarCollapsed,
        articles: s.articles,
        supportTickets: s.supportTickets,
        mcpDeclarations: s.mcpDeclarations,
      }),
    },
  ),
);

channel?.addEventListener("message", (e: MessageEvent<SyncEnvelope>) => {
  // `persist` is absent when storage is unavailable (SSR/tests): the
  // middleware early-returns without it, so rehydrate must be optional.
  if (e.data?.state === "update") void useStore.persist?.rehydrate();
});

/** Resolves the effective scheme in the browser (see {@link resolveSchemePolicy}). */
export function resolveScheme(
  policy: ThemePolicy,
  user: ColorScheme,
  fallback: ColorScheme,
): "dark" | "light" {
  return resolveSchemePolicy(
    policy,
    user,
    fallback,
    window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
}

export { PANEL_SLUG_PATTERN, RESERVED_SLUGS, validatePanelSlug } from "./policy";
