/**
 * Browser entry point for the production client.
 *
 * When the server rendered the shell (`src/client/ssr.tsx`), `#root` already
 * contains markup and this hydrates it; on a bare load it mounts fresh. The
 * bootstrap is read from `window.__ALUMNIGRAD__` (injected by the server) and
 * falls back to the institutional defaults when absent.
 */
import { createRoot, hydrateRoot } from "react-dom/client";
import { App } from "./App";
import type { ClientBootstrap } from "./types.d";

/** Institutional defaults used when the server injected no bootstrap. */
export const FALLBACK_BOOTSTRAP: ClientBootstrap = {
  panelSlug: "dashboard",
  scope: null,
  defaultLocale: "id",
  defaultTimezone: "Asia/Jakarta",
  siteName: "AlumniGrad",
};

/** Reads the server-injected bootstrap, or the fallback when absent. */
export function readBootstrap(): ClientBootstrap {
  return window.__ALUMNIGRAD__ ?? FALLBACK_BOOTSTRAP;
}

const root = document.getElementById("root");
if (root !== null) {
  const bootstrap = readBootstrap();
  if (root.hasChildNodes()) {
    hydrateRoot(root, <App bootstrap={bootstrap} />);
  } else {
    createRoot(root).render(<App bootstrap={bootstrap} />);
  }
}
