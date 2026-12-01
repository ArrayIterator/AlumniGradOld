import { create } from "zustand";
import type { Envelope, Modules } from "../shared/types";

declare const BUILD_ID: string;

type Store = { modules: Modules; setModules: (modules: Modules) => void };
export function createAppStore(initial: Modules) {
  const channel = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(BUILD_ID);
  const store = create<Store>((set) => ({
    modules: initial,
    setModules: (modules) => {
      set({ modules });
      channel?.postMessage({ state: "modules", cmd: "replace", type: "sync", payload: modules } satisfies Envelope);
    },
  }));
  if (channel) channel.onmessage = ({ data }: MessageEvent<Envelope>) => {
    if (data?.state === "modules" && data.cmd === "replace" && data.type === "sync" &&
        data.payload && typeof data.payload === "object") {
      const payload = data.payload as Record<string, unknown>;
      if (["ai-mcp", "forum", "events", "certificates"].every((key) => typeof payload[key] === "boolean")) {
        store.setState({ modules: payload as Modules });
      }
    }
  };
  return store;
}
