/**
 * `locale.*` and `translation.*`: locale switching and the Translations manager
 * (Localization → Translations). The `translations` table stores, per
 * `(locale, domain, context, source_key)`, both the shipped `default_value` and the
 * current `value`, plus `is_override` (1 exactly when an admin changed the value
 * away from its default — including for `en`, which is overridable like any other
 * locale). `domain` is `core` for system-wide strings (`locales/*.json`) and
 * `theme` for theme strings (`themes/<slug>/locales/*.json`).
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { scanThemeStrings } from "../../../shared/theme";
import { isValidTimezone } from "../../../shared/timezones";
import { audit } from "../../audit";
import { findSession, SESSION_COOKIE, type SessionScope } from "../../auth/sessions";
import { type Db, fromDbTime, likeEscape, newId, toDbTime, toNumber } from "../../db";
import { loadLocaleBundle } from "../../http/theme-loader";
import { method, RPC_ERRORS, type RpcContext, RpcError, type RpcRegistry, readCookie } from "../core";
import { bool, oneOf, optStr, paging, str } from "../params";

type P = Record<string, unknown>;

const LOCALE_PATTERN = /^[a-z]{2,3}$/;
const DOMAINS = ["core", "theme"] as const;
type Domain = (typeof DOMAINS)[number];
const STATUSES = ["all", "untranslated", "overridden", "translated"] as const;
type ListStatus = (typeof STATUSES)[number];

/** One translation row as returned by `translation.list` / `translation.scan`. */
export interface TranslationRow {
  locale: string;
  domain: string;
  context: string;
  sourceKey: string;
  defaultValue: string;
  value: string;
  isOverride: boolean;
  status: "untranslated" | "overridden" | "translated";
  updatedAt: string | null;
}

function toRow(r: Record<string, unknown>): TranslationRow {
  const isOverride = Number(r.is_override) === 1;
  const value = String(r.value);
  const sourceKey = String(r.source_key);
  return {
    locale: String(r.locale),
    domain: String(r.domain),
    context: String(r.context ?? ""),
    sourceKey,
    defaultValue: String(r.default_value),
    value,
    isOverride,
    status: isOverride ? "overridden" : value === sourceKey ? "untranslated" : "translated",
    updatedAt: fromDbTime(r.updated_at),
  };
}

function localeParam(p: P, ctx: RpcContext, fallback?: string): string {
  const value = p.locale === undefined ? (fallback ?? ctx.site.defaultLocale) : str(p, "locale", 5);
  if (!LOCALE_PATTERN.test(value)) {
    throw new RpcError(RPC_ERRORS.invalidParams, "Invalid params: locale", { field: "locale" });
  }
  return value;
}

function domainParam(p: P): Domain {
  return oneOf(p, "domain", DOMAINS);
}

function contextParam(p: P): string {
  return optStr(p, "context", 64) ?? "";
}

/** Shipped default for a key: theme bundle, then core bundle, then the source key itself. */
async function bundleDefault(
  ctx: RpcContext,
  locale: string,
  domain: Domain,
  sourceKey: string,
): Promise<string> {
  const dir =
    domain === "theme"
      ? join(ctx.config.themesDir, ctx.site.activeTheme, "locales")
      : join(ctx.config.themesDir, "..", "locales");
  const bundle = await loadLocaleBundle(dir, locale);
  return bundle[sourceKey] ?? sourceKey;
}

async function findRow(
  db: Db,
  locale: string,
  domain: Domain,
  context: string,
  sourceKey: string,
): Promise<Record<string, unknown> | null> {
  const rows = await db.sql`SELECT * FROM translations
    WHERE locale = ${locale} AND domain = ${domain} AND context = ${context} AND source_key = ${sourceKey}`;
  return (rows[0] as Record<string, unknown> | undefined) ?? null;
}

/** Reads every `*.hbs` template source of the active theme, keyed by template name. */
async function themeSources(ctx: RpcContext): Promise<Record<string, string>> {
  const dir = join(ctx.config.themesDir, ctx.site.activeTheme);
  const sources: Record<string, string> = {};
  const readDir = async (sub: string, prefix: string) => {
    for (const file of await readdir(join(dir, sub)).catch(() => [] as string[])) {
      if (!file.endsWith(".hbs")) {
        continue;
      }
      const name = file.slice(0, -4);
      sources[`${prefix}${name}`] = await Bun.file(join(dir, sub, file)).text();
    }
  };
  await readDir("", "");
  await readDir("partials", "partials/");
  return sources;
}

/** Translation methods. */
export const i18nMethods: RpcRegistry = {
  "locale.switch": method<P>({
    auth: "public",
    async handler(p, ctx) {
      const locale = localeParam(p, ctx);
      if (!ctx.site.enabledLocales.includes(locale)) {
        throw new RpcError(RPC_ERRORS.invalidParams, `Locale "${locale}" is not enabled`, {
          field: "locale",
        });
      }
      const timezone = p.timezone === undefined ? null : str(p, "timezone", 64);
      if (timezone !== null && !isValidTimezone(timezone)) {
        throw new RpcError(RPC_ERRORS.invalidParams, "Invalid params: timezone", { field: "timezone" });
      }
      // Persist for a signed-in caller (users first, then members); anonymous
      // visitors get the validated choice back and the client stores it.
      // Values are bound parameters, never interpolated SQL.
      let persisted = false;
      for (const scope of ["users", "members"] as const satisfies readonly SessionScope[]) {
        const session = await findSession(ctx.db, scope, readCookie(ctx.req, SESSION_COOKIE[scope]));
        if (!session) {
          continue;
        }
        const now = toDbTime(new Date());
        if (scope === "users") {
          if (timezone !== null) {
            await ctx.db
              .sql`UPDATE users SET preferred_locale = ${locale}, timezone = ${timezone}, updated_at = ${now} WHERE id = ${session.ownerId}`;
          } else {
            await ctx.db
              .sql`UPDATE users SET preferred_locale = ${locale}, updated_at = ${now} WHERE id = ${session.ownerId}`;
          }
        } else {
          if (timezone !== null) {
            await ctx.db
              .sql`UPDATE members SET preferred_locale = ${locale}, timezone = ${timezone}, updated_at = ${now} WHERE id = ${session.ownerId}`;
          } else {
            await ctx.db
              .sql`UPDATE members SET preferred_locale = ${locale}, updated_at = ${now} WHERE id = ${session.ownerId}`;
          }
        }
        persisted = true;
        break;
      }
      return {
        locale,
        timezone: timezone ?? ctx.site.defaultTimezone,
        defaultLocale: ctx.site.defaultLocale,
        enabledLocales: ctx.site.enabledLocales,
        persisted,
      };
    },
  }),

  "translation.list": method<P>({
    auth: "users",
    grant: "translation:read",
    async handler(p, ctx) {
      const { limit, offset } = paging(p);
      const locale = localeParam(p, ctx);
      const domain = p.domain === undefined ? null : domainParam(p);
      const status = oneOf(p, "status", STATUSES, "all") as ListStatus;
      const search = optStr(p, "search", 120);
      const pattern = search ? `%${likeEscape(search.toLowerCase())}%` : null;
      const where = ctx.db.sql`WHERE locale = ${locale}
        ${domain ? ctx.db.sql`AND domain = ${domain}` : ctx.db.sql``}
        ${status === "overridden" ? ctx.db.sql`AND is_override = 1` : ctx.db.sql``}
        ${status === "untranslated" ? ctx.db.sql`AND is_override = 0 AND value = source_key` : ctx.db.sql``}
        ${status === "translated" ? ctx.db.sql`AND is_override = 0 AND value <> source_key` : ctx.db.sql``}
        ${pattern ? ctx.db.sql`AND (LOWER(source_key) LIKE ${pattern} ESCAPE '!' OR LOWER(value) LIKE ${pattern} ESCAPE '!')` : ctx.db.sql``}`;
      const rows = await ctx.db
        .sql`SELECT * FROM translations ${where} ORDER BY domain, source_key LIMIT ${limit} OFFSET ${offset}`;
      const [count] = await ctx.db.sql`SELECT COUNT(*) AS n FROM translations ${where}`;
      return { items: (rows as Record<string, unknown>[]).map(toRow), total: toNumber(count?.n) };
    },
  }),

  "translation.scan": method<P>({
    auth: "users",
    grant: "translation:read",
    async handler(p, ctx) {
      const locales = ctx.site.enabledLocales;
      const domain = p.domain === undefined ? null : domainParam(p);
      const scanned = scanThemeStrings(await themeSources(ctx));
      const now = toDbTime(new Date());
      // Every scanned theme key gets a row per enabled locale; the shipped bundle
      // value becomes its default, the source key when no bundle translates it.
      // Existing rows keep their override; only their default is refreshed.
      for (const key of scanned) {
        for (const locale of locales) {
          const def = await bundleDefault(ctx, locale, "theme", key.sourceKey);
          const existing = await findRow(ctx.db, locale, "theme", key.context, key.sourceKey);
          if (!existing) {
            await ctx.db
              .sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at)
              VALUES (${newId()}, ${locale}, 'theme', ${key.context}, ${key.sourceKey}, ${def}, ${def}, 0, ${now})`;
          } else if (existing.default_value !== def) {
            await ctx.db.sql`UPDATE translations SET default_value = ${def}, updated_at = ${now}
              WHERE locale = ${locale} AND domain = 'theme' AND context = ${key.context} AND source_key = ${key.sourceKey}`;
          }
          if (key.plural !== undefined) {
            const pluralDef = await bundleDefault(ctx, locale, "theme", key.plural);
            const pluralRow = await findRow(ctx.db, locale, "theme", key.context, key.plural);
            if (!pluralRow) {
              await ctx.db
                .sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at)
                VALUES (${newId()}, ${locale}, 'theme', ${key.context}, ${key.plural}, ${pluralDef}, ${pluralDef}, 0, ${now})`;
            }
          }
        }
      }
      const filter = domain ? ctx.db.sql`WHERE domain = ${domain}` : ctx.db.sql``;
      const rows = await ctx.db.sql`SELECT * FROM translations ${filter} ORDER BY domain, source_key`;
      const items = (rows as Record<string, unknown>[]).map((r) => ({
        ...toRow(r),
        templates: scanned
          .filter((k) => k.sourceKey === String(r.source_key) && k.context === String(r.context ?? ""))
          .flatMap((k) => k.templates),
      }));
      const counts = {
        total: items.length,
        untranslated: items.filter((i) => i.status === "untranslated").length,
        overridden: items.filter((i) => i.status === "overridden").length,
        translated: items.filter((i) => i.status === "translated").length,
      };
      return { items, ...counts, scannedKeys: scanned.length };
    },
  }),

  "translation.save": method<P>({
    auth: "users",
    grant: "translation:update",
    async handler(p, ctx) {
      const locale = localeParam(p, ctx);
      if (!ctx.site.enabledLocales.includes(locale)) {
        throw new RpcError(RPC_ERRORS.invalidParams, `Locale "${locale}" is not enabled`, {
          field: "locale",
        });
      }
      const domain = domainParam(p);
      const context = contextParam(p);
      const sourceKey = str(p, "sourceKey", 500);
      const value = str(p, "value", 5000);
      const now = toDbTime(new Date());
      const existing = await findRow(ctx.db, locale, domain, context, sourceKey);
      const defaultValue = existing
        ? String(existing.default_value)
        : await bundleDefault(ctx, locale, domain, sourceKey);
      const isOverride = value !== defaultValue ? 1 : 0;
      if (existing) {
        await ctx.db
          .sql`UPDATE translations SET value = ${value}, is_override = ${isOverride}, updated_at = ${now}
          WHERE locale = ${locale} AND domain = ${domain} AND context = ${context} AND source_key = ${sourceKey}`;
      } else {
        await ctx.db
          .sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at)
          VALUES (${newId()}, ${locale}, ${domain}, ${context}, ${sourceKey}, ${defaultValue}, ${value}, ${isOverride}, ${now})`;
      }
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "translation.save",
        resourceType: "translation",
        resourceId: `${locale}:${domain}:${sourceKey}`,
        after: { locale, domain, context, sourceKey, value, isOverride: isOverride === 1 },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return {
        locale,
        domain,
        context,
        sourceKey,
        defaultValue,
        value,
        isOverride: isOverride === 1,
        status: isOverride === 1 ? "overridden" : value === sourceKey ? "untranslated" : "translated",
      };
    },
  }),

  "translation.reset": method<P>({
    auth: "users",
    grant: "translation:update",
    async handler(p, ctx) {
      const locale = localeParam(p, ctx);
      const domain = domainParam(p);
      const context = contextParam(p);
      const sourceKey = str(p, "sourceKey", 500);
      const existing = await findRow(ctx.db, locale, domain, context, sourceKey);
      if (!existing) {
        throw new RpcError(RPC_ERRORS.notFound, "Translation not found");
      }
      await ctx.db
        .sql`UPDATE translations SET value = default_value, is_override = 0, updated_at = ${toDbTime(new Date())}
        WHERE locale = ${locale} AND domain = ${domain} AND context = ${context} AND source_key = ${sourceKey}`;
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "translation.reset",
        resourceType: "translation",
        resourceId: `${locale}:${domain}:${sourceKey}`,
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return toRow({ ...existing, value: existing.default_value, is_override: 0 });
    },
  }),

  "translation.resetAll": method<P>({
    auth: "users",
    grant: "translation:update",
    async handler(p, ctx) {
      const locale = localeParam(p, ctx);
      const domain = p.domain === undefined ? null : domainParam(p);
      const confirmed = bool(p, "confirm", false);
      if (!confirmed) {
        throw new RpcError(
          RPC_ERRORS.confirmationRequired,
          "Resetting overrides needs explicit confirmation",
          { risks: ["translation_reset_all"] },
        );
      }
      const where = domain
        ? ctx.db.sql`WHERE locale = ${locale} AND domain = ${domain}`
        : ctx.db.sql`WHERE locale = ${locale}`;
      const updated = await ctx.db.sql`UPDATE translations SET value = default_value, is_override = 0,
        updated_at = ${toDbTime(new Date())} ${where} AND is_override = 1`;
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "translation.resetAll",
        resourceType: "translation",
        resourceId: `${locale}:${domain ?? "all"}`,
        after: { resetCount: updated.count ?? 0 },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return { locale, domain: domain ?? "all", resetCount: updated.count ?? 0 };
    },
  }),
};
