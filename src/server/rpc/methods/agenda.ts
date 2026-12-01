/**
 * `agenda.*`: institutional/academic calendar with IANA timezone rendering and `.ics` export.
 *
 * User-facing messages are English source keys rendered through the layered
 * translator (see `src/server/content/forum.ts`): DB overrides (any locale,
 * including `en`) → theme bundle → core bundle → module fallbacks → raw key.
 * The tables {@link AGENDA_STRINGS} / {@link AGENDA_STRINGS_ID} list every key
 * this module can emit, for `{{__ "..."}}` scanning and bundle seeding.
 */

import type { Translator } from "../../../shared/theme";
import { isValidTimezone, resolveTimezone } from "../../../shared/timezones";
import { audit } from "../../audit";
import {
  AGENDA_KINDS,
  AGENDA_STRINGS,
  AGENDA_STRINGS_ID,
  AGENDA_VISIBILITIES,
  type AgendaKind,
  type AgendaVisibility,
  createAgenda,
  listAgendas,
  toIcs,
  upcomingAgendas,
} from "../../content/agenda";
import { identityFallback, moduleTranslator } from "../../content/forum";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { int, oneOf, optStr, str } from "../params";

type P = Record<string, unknown>;

/** Module-owned fallback dictionaries (lowest layer, below the file bundles). */
const FALLBACKS = { en: identityFallback(AGENDA_STRINGS), id: AGENDA_STRINGS_ID };

/**
 * Resolves the render timezone for a call: an explicit valid `timezone` param wins,
 * otherwise the institutional default from settings.
 * @param p - RPC params.
 * @param ctx - call context carrying site settings.
 * @param t - translator for the invalid-timezone message.
 * @returns a valid IANA identifier.
 * @throws {RpcError} `invalidParams` when the supplied timezone is unknown.
 */
function resolveCallTimezone(p: P, ctx: { site: { defaultTimezone: string } }, t: Translator): string {
  const requested = optStr(p, "timezone", 64);
  if (requested !== null && !isValidTimezone(requested)) {
    throw new RpcError(RPC_ERRORS.invalidParams, t.translate(AGENDA_STRINGS.invalidTimezone), {
      field: "timezone",
    });
  }
  return resolveTimezone(null, null, requested ?? ctx.site.defaultTimezone);
}

function readIso(p: P, field: string, t: Translator): string {
  const value = str(p, field, 40);
  if (Number.isNaN(Date.parse(value))) {
    throw new RpcError(RPC_ERRORS.invalidParams, t.translate(AGENDA_STRINGS.invalidIsoDate, { field }), {
      field,
    });
  }
  return new Date(value).toISOString();
}

/** Agenda methods. */
export const agendaMethods: RpcRegistry = {
  "agenda.list": method<P>({
    auth: "users",
    grant: "agenda:read",
    module: "agenda",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "agenda", FALLBACKS);
      return listAgendas(
        ctx.db,
        {
          kind: p.kind === undefined ? undefined : oneOf(p, "kind", AGENDA_KINDS),
          visibility: p.visibility === undefined ? undefined : oneOf(p, "visibility", AGENDA_VISIBILITIES),
          limit: int(p, "limit", 1, 100, 20),
          cursor: optStr(p, "cursor", 512),
          timeZone: resolveCallTimezone(p, ctx, t),
        },
        t,
      );
    },
  }),

  "agenda.upcoming": method<P>({
    auth: "public",
    module: "agenda",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "agenda", FALLBACKS);
      const items = await upcomingAgendas(ctx.db, {
        kind: p.kind === undefined ? undefined : oneOf(p, "kind", AGENDA_KINDS),
        // Anonymous callers only ever see public entries; alumni/member entries stay
        // behind `agenda.list`.
        visibility: "public",
        limit: int(p, "limit", 1, 100, 20),
        timeZone: resolveCallTimezone(p, ctx, t),
      });
      return { items };
    },
  }),

  "agenda.create": method<P>({
    auth: "users",
    grant: "agenda:create",
    module: "agenda",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "agenda", FALLBACKS);
      const actor = ctx.session?.ownerId ?? "";
      const timeZone = resolveCallTimezone(p, ctx, t);
      const item = await createAgenda(
        ctx.db,
        {
          title: str(p, "title", 255),
          kind: oneOf(p, "kind", AGENDA_KINDS),
          startsAt: readIso(p, "startsAt", t),
          endsAt: readIso(p, "endsAt", t),
          location: optStr(p, "location", 255),
          visibility: oneOf(p, "visibility", AGENDA_VISIBILITIES, "public"),
          rrule: optStr(p, "rrule", 255),
        },
        timeZone,
        t,
      );
      await audit(ctx.db, {
        actorUserId: actor,
        action: "agenda.create",
        resourceType: "agenda",
        resourceId: item.id,
        after: { title: item.title, kind: item.kind, startsAt: item.startsAt },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return item;
    },
  }),

  "agenda.ics": method<P>({
    auth: "public",
    module: "agenda",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "agenda", FALLBACKS);
      const timeZone = resolveCallTimezone(p, ctx, t);
      const kind: AgendaKind | undefined = p.kind === undefined ? undefined : oneOf(p, "kind", AGENDA_KINDS);
      const items = await upcomingAgendas(ctx.db, {
        kind,
        // The public feed exports public entries only.
        visibility: "public" as AgendaVisibility,
        limit: int(p, "limit", 1, 500, 100),
        timeZone,
      });
      const uidDomain = new URL(ctx.site.siteUrl).hostname;
      return {
        ics: toIcs(items, { timeZone, uidDomain, calendarName: ctx.site.siteName }),
        timezone: timeZone,
        count: items.length,
      };
    },
  }),
};

/** Readable aliases for the method names this module registers. */
export const AGENDA_METHOD_NAMES = Object.keys(agendaMethods);
