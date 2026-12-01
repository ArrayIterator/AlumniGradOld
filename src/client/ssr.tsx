/**
 * Server-side rendering shell for the production client.
 *
 * Renders the panel / portal shell to HTML with `renderToString`, injects the
 * anti-FOUC script (color-scheme policy applied before first paint) and the
 * bootstrap JSON, and references the `Bun.build` output in `dist/client`
 * (static files on disk for Nginx — never embedded in the server binary).
 */
import { renderToString } from "react-dom/server";
import { ANTI_FOUC_SCRIPT } from "../shared/theme";
import { App } from "./App";
import type { ClientBootstrap } from "./types.d";

/** Escapes `</script>` inside embedded JSON so the bootstrap cannot break out of its tag. */
export function safeBootstrapJson(bootstrap: ClientBootstrap): string {
  return JSON.stringify(bootstrap).replace(/</g, "\\u003c");
}

/** Escapes text for an HTML element body (`<title>`); `siteName` is admin-set but must never break out of its tag. */
export function escapeHtmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Renders the full client shell document.
 * @param bootstrap - panel slug, scope, locale/timezone defaults and site name.
 * @param clientJs - public path of the built client bundle (default `/client/main.js`).
 * @returns a complete HTML document.
 */
export function renderClientShell(bootstrap: ClientBootstrap, clientJs = "/client/main.js"): string {
  const app = renderToString(<App bootstrap={bootstrap} />);
  return [
    "<!doctype html>",
    `<html lang="${bootstrap.defaultLocale}">`,
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${escapeHtmlText(bootstrap.siteName)}</title>`,
    `<script>${ANTI_FOUC_SCRIPT}</script>`,
    `<script>window.__ALUMNIGRAD__=${safeBootstrapJson(bootstrap)};</script>`,
    "</head>",
    "<body>",
    `<div id="root">${app}</div>`,
    `<script type="module" src="${clientJs}"></script>`,
    "</body>",
    "</html>",
  ].join("\n");
}
