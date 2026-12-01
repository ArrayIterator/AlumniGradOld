/**
 * Production client store (SKILL.md §3): Zustand single source of truth with
 * cross-tab sync over a `BroadcastChannel` named after the `Bun.build`
 * `define`-injected `BUILD_ID` (`<version>-<CSPRNG_hex>`, stable per build).
 *
 * Channel topics are categorized RPC commands (`settings.update`,
 * `module.toggle`, `article.save`, …) — the same names the server exposes at
 * `/api/rpc`, so a tab that receives an event knows exactly which RPC call
 * produced it. Sessions themselves are never broadcast: only the fact that
 * they changed is, and each tab re-reads its own `auth.session`.
 */
import { create } from "zustand";
import type { ModuleKey, Settings } from "../../shared/settings";
import { DEFAULT_MODULES, DEFAULT_SETTINGS } from "../../shared/settings";
import type { SessionAccount } from "./rpc";

/** Cross-tab envelope; `cmd` doubles as the RPC topic. */
export interface SyncEnvelope {
  state: "fetch" | "update" | "invalidate" | "error";
  cmd: string;
  type: "request" | "response" | "event";
  payload: unknown;
}

/** Locale & timezone preferences resolved for the signed-in account. */
export interface ClientLocale {
  /** Effective locale (ISO 639-1), e.g. `id`. */
  locale: string;
  /** Effective timezone (IANA), e.g. `Asia/Jakarta`. */
  timezone: string;
}

/** Toast shown in the client shell. */
export interface ClientToast {
  id: number;
  tone: "success" | "info" | "warning" | "danger";
  message: string;
}

/** Client application state. */
export interface ClientState {
  /** Signed-in account, or `null` when anonymous. */
  account: SessionAccount | null;
  /** CSRF token for state-changing RPC calls (never persisted). */
  csrfToken: string | null;
  /** Superadmin settings (fetched via `setting.get`). */
  settings: Settings;
  /** Runtime module toggles (fetched via `module.list`). */
  modules: Record<ModuleKey, boolean>;
  /** Effective locale & timezone for display. */
  locale: ClientLocale;
  /** Whether the client has finished its initial `auth.session` load. */
  ready: boolean;
  /** Toasts queued by the shell. */
  toasts: ClientToast[];
  /** Replaces the session (sign-in / sign-out / refresh). */
  setSession: (account: SessionAccount | null, csrfToken: string | null) => void;
  /** Applies a settings patch and broadcasts `settings.update`. */
  updateSettings: (patch: Partial<Settings>) => void;
  /** Toggles one module and broadcasts `module.toggle`. */
  toggleModule: (key: ModuleKey) => void;
  /** Sets the effective locale / timezone for display. */
  setLocale: (locale: Partial<ClientLocale>) => void;
  /** Queues a toast (auto-dismissed by the shell after 3.5s). */
  toast: (message: string, tone?: ClientToast["tone"]) => void;
  /** Removes one toast by id. */
  dismissToast: (id: number) => void;
}

/** Broadcast channel for this build; `null` on the server / in tests without one. */
export function clientChannelName(buildId: string): string {
  return `alumnigrad:${buildId}`;
}

/** Creates the channel for `buildId`, or `null` when `BroadcastChannel` is unavailable. */
export function createClientChannel(buildId: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") {
    return null;
  }
  return new BroadcastChannel(clientChannelName(buildId));
}

/**
 * `BUILD_ID` is injected by `Bun.build` `define` in the browser bundle; outside a
 * build (tests, SSR) it is undeclared, so fall back to a stable dev id instead
 * of throwing at module load.
 */
const BUILD_ID_VALUE = typeof BUILD_ID === "string" ? BUILD_ID : "dev";

const channel: BroadcastChannel | null = createClientChannel(BUILD_ID_VALUE);

function broadcast(cmd: string, payload: unknown): void {
  const envelope: SyncEnvelope = { state: "update", cmd, type: "event", payload };
  channel?.postMessage(envelope);
}

let toastSeq = 0;

/** Production client store. */
export const useClientStore = create<ClientState>()((set, get) => ({
  account: null,
  csrfToken: null,
  settings: DEFAULT_SETTINGS,
  modules: DEFAULT_MODULES,
  locale: { locale: DEFAULT_SETTINGS.defaultLocale, timezone: DEFAULT_SETTINGS.defaultTimezone },
  ready: false,
  toasts: [],
  setSession: (account, csrfToken) => {
    set({ account, csrfToken, ready: true });
    broadcast("auth.session", { signedIn: account !== null, scope: account?.scope ?? null });
  },
  updateSettings: (patch) => {
    set({ settings: { ...get().settings, ...patch } });
    broadcast("settings.update", patch);
  },
  toggleModule: (key) => {
    const modules = { ...get().modules, [key]: !get().modules[key] };
    set({ modules });
    broadcast("module.toggle", { key, enabled: modules[key] });
  },
  setLocale: (locale) => set({ locale: { ...get().locale, ...locale } }),
  toast: (message, tone = "success") => {
    const id = ++toastSeq;
    set({ toasts: [...get().toasts, { id, tone, message }] });
    setTimeout(() => get().dismissToast(id), 3500);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

/** Re-reads the session when another tab reports a session change. */
channel?.addEventListener("message", (event: MessageEvent<SyncEnvelope>) => {
  if (event.data?.cmd === "auth.session" && event.data.state === "update") {
    useClientStore.setState({ ready: false });
  }
});
