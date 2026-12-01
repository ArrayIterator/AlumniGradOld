/**
 * Client bootstrap data injected by the server into the SSR shell
 * (`src/client/ssr.tsx`): the panel slug, the signed-in scope, and the
 * institutional locale/timezone defaults. `BUILD_ID` itself is declared in
 * `mockup/types.d.ts` and injected by `Bun.build` `define` in
 * `src/client/build.ts`.
 */

/** Server-injected bootstrap for the production client. */
export interface ClientBootstrap {
  /** Dynamic panel base path, e.g. `dashboard`. */
  panelSlug: string;
  /** Session scope of the signed-in account, or `null` when anonymous. */
  scope: "users" | "members" | null;
  /** Institutional default locale (ISO 639-1). */
  defaultLocale: string;
  /** Institutional default timezone (IANA). */
  defaultTimezone: string;
  /** Site name shown in the shell header. */
  siteName: string;
}

declare global {
  interface Window {
    /** Bootstrap data rendered into the SSR shell; absent on a bare client load. */
    __ALUMNIGRAD__?: ClientBootstrap;
  }
}

export type { ClientBootstrap as Bootstrap };
