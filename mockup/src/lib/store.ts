import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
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
import type { ColorScheme, ThemePolicy } from "./policy";
import { resolveSchemePolicy } from "./policy";

export type { ColorScheme, ThemePolicy } from "./policy";
export type ModuleKey =
  | "ai-mcp"
  | "forum"
  | "agenda"
  | "events"
  | "certificates"
  | "support"
  | "commerce"
  | "careers"
  | "campaigns";

/** Superadmin-governed settings mirrored from the `settings` table. */
export interface Settings {
  siteUrl: string;
  hostMode: "force_redirect" | "allow_any";
  panelSlug: string;
  themePolicy: ThemePolicy;
  defaultTheme: ColorScheme;
  allowUserRegistration: boolean;
  allowMemberRegistration: boolean;
  defaultRegistrationStatus: "pending" | "active";
  allowPasswordReset: boolean;
  passkeyRecovery: boolean;
  maintenanceMode: boolean;
  chunkSizeKb: number;
  maxFileSizeMb: number;
  argonMemoryKib: number;
  argonParallelism: number;
  activeTheme: string;
}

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

interface MockupState {
  settings: Settings;
  colorScheme: ColorScheme;
  modules: Record<ModuleKey, boolean>;
  sidebarCollapsed: boolean;
  articles: Article[];
  media: MediaItem[];
  supportTickets: SupportTicket[];
  mcpDeclarations: McpDeclaration[];
  toasts: Toast[];
  updateSettings: (patch: Partial<Settings>) => void;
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

export const DEFAULT_SETTINGS: Settings = {
  siteUrl: "https://alumni.nit.ac.id",
  hostMode: "force_redirect",
  panelSlug: "dashboard",
  themePolicy: "all_enabled",
  defaultTheme: "system",
  allowUserRegistration: false,
  allowMemberRegistration: true,
  defaultRegistrationStatus: "pending",
  allowPasswordReset: true,
  passkeyRecovery: true,
  maintenanceMode: false,
  chunkSizeKb: 2048,
  maxFileSizeMb: 64,
  argonMemoryKib: 20480,
  argonParallelism: 2,
  activeTheme: "default",
};

const DEFAULT_MODULES: Record<ModuleKey, boolean> = {
  "ai-mcp": true,
  forum: true,
  agenda: true,
  events: true,
  certificates: true,
  support: true,
  commerce: true,
  careers: true,
  campaigns: true,
};

const channel =
  typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(`alumnigrad:${BUILD_ID}`) : null;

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
  if (e.data?.state === "update") void useStore.persist.rehydrate();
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
