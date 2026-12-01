/**
 * Translation lookup for the certificates, support and commerce modules.
 *
 * Resolution order (SKILL.md §3, implemented by the shared `createTranslator`
 * in `src/shared/theme.ts`, reused here read-only): DB admin overrides in the
 * `translations` table → active theme bundle (`themes/<slug>/locales/`) → core
 * bundle (`locales/`) → the English source key itself. The English source key
 * is the fallback, never a hardcoded English string that bypasses overrides:
 * an `en` row in `translations` for a module domain wins over every bundle,
 * including for the `en` locale itself.
 *
 * This module only *reads* overrides. It never writes translations except for
 * {@link resetModuleTranslation}, which restores one row's `value` to its
 * shipped `default_value` (per-field reset, same storage operation as the
 * Translations manager's `translation.reset`). There is no
 * Translations Management UI here — that belongs to the Localization dashboard
 * (Worker A/D); this file only makes this module's strings overridable,
 * resettable and scannable through the key catalog below.
 *
 * Security invariants: bundle file reads are confined to the known
 * `locales/` / theme directories (no caller-controlled paths); DB lookups are
 * bound parameters scoped to one module domain plus `core`; reset only touches
 * rows whose source key belongs to this module's catalog, and it never deletes
 * a row — it restores `value` to `default_value`, so the shipped default is
 * never lost.
 */
import { join } from "node:path";
import {
  createTranslator,
  interpolateVars,
  type TranslationBundle,
  type TranslationDictionary,
  type Translator,
} from "../../shared/theme";
import { type Db, toDbTime } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";

/** Translation domains owned by these three modules (`translations.domain`). */
export const MODULE_I18N_DOMAINS = ["certificates", "support", "commerce"] as const;
/** A translation domain owned by these three modules. */
export type ModuleI18nDomain = (typeof MODULE_I18N_DOMAINS)[number];

/**
 * Scannable catalog of every user-facing source key these modules emit, per
 * domain. Keys are the English source strings passed literally to
 * `Translator.translate` (grep-able, and the same strings a `{{__}}` scan of
 * theme templates would extract). Add a key here whenever a new user-facing
 * message is added; never emit a user-facing string that is not listed.
 */
export const MODULE_TRANSLATION_KEYS: Record<ModuleI18nDomain, readonly string[]> = {
  certificates: [
    "Invalid params: cursor is malformed",
    "Invalid template layout: not valid JSON",
    "Invalid template layout: must be an object",
    "Invalid template layout: width must be 1–5000",
    "Invalid template layout: height must be 1–5000",
    "Invalid template layout: fields must be an array",
    "Invalid template layout: field {{index}} must be an object",
    "Invalid template layout: field {{index}} key must be one of {{keys}}",
    "Invalid template layout: field {{index}} {{axis}} must be a number in 0–1000",
    "Invalid template layout: field {{index}} size must be 6–120",
    "Invalid template layout: field {{index}} align must be left, center or right",
    "Certificate template not found",
    "Ticket not found",
    "Ticket is revoked and cannot receive a certificate",
    "Ticket already has a certificate",
    "Invalid params: ticket has no holder name",
    "Could not allocate a certificate number",
    "Certificate not found",
    "Invalid params: id or certNo is required",
  ],
  support: [
    "Invalid params: cursor is malformed",
    "Support category not found",
    "Event not found",
    "Product not found",
    "Invoice not found",
    "Could not allocate a ticket number",
    "Members cannot send internal notes",
    "Ticket not found",
    "Assignee user not found",
    "You can only view your own tickets",
    "You can only reply to your own tickets",
    "Authentication required",
    "Missing grant: {{grant}}",
  ],
  commerce: [
    "Invalid params: cursor is malformed",
    "Product not found",
    "Product is not active",
    "Insufficient stock for this product",
    "Order must contain at least one item",
    "Invalid params: quantity must be at least 1",
    "Could not allocate an order number",
    "Order not found",
    "Invoice not found",
    "Invoice must contain at least one line",
    "Invalid params: unitPrice must be >= 0",
    "Invalid params: tax rate must be 0–10000 basis points",
    "Payment exceeds the outstanding balance",
    "Invoice is void and cannot accept payments",
    "You can only view your own invoices",
    "Authentication required",
    "Missing grant: {{grant}}",
    "Invalid params: items must be an array",
    "Invalid params: lines must be an array",
    "Invalid params: dueAt must be an ISO date",
    "SKU already in use",
  ],
};

/**
 * Indonesian (`id`) counterparts for every key in {@link MODULE_TRANSLATION_KEYS},
 * per domain. These are the module's built-in core-bundle defaults for `id`:
 * {@link loadModuleTranslator} merges them under the file bundles, so a key
 * renders in Indonesian even before Worker A copies the pairs into
 * `locales/id.json` / `themes/default/locales/id.json` (the file bundles win
 * when present, with identical values, so copying them changes nothing).
 * Every English key MUST have an entry here — the test suite enforces exact
 * coverage in both directions — and `{{name}}` placeholders are preserved
 * verbatim so interpolation works identically in both languages.
 */
export const MODULE_TRANSLATIONS_ID: Record<ModuleI18nDomain, Record<string, string>> = {
  certificates: {
    "Invalid params: cursor is malformed": "Parameter tidak valid: cursor rusak",
    "Invalid template layout: not valid JSON": "Layout template tidak valid: bukan JSON yang valid",
    "Invalid template layout: must be an object": "Layout template tidak valid: harus berupa objek",
    "Invalid template layout: width must be 1–5000": "Layout template tidak valid: lebar harus 1–5000",
    "Invalid template layout: height must be 1–5000": "Layout template tidak valid: tinggi harus 1–5000",
    "Invalid template layout: fields must be an array":
      "Layout template tidak valid: fields harus berupa array",
    "Invalid template layout: field {{index}} must be an object":
      "Layout template tidak valid: field {{index}} harus berupa objek",
    "Invalid template layout: field {{index}} key must be one of {{keys}}":
      "Layout template tidak valid: kunci field {{index}} harus salah satu dari {{keys}}",
    "Invalid template layout: field {{index}} {{axis}} must be a number in 0–1000":
      "Layout template tidak valid: {{axis}} field {{index}} harus berupa angka 0–1000",
    "Invalid template layout: field {{index}} size must be 6–120":
      "Layout template tidak valid: ukuran field {{index}} harus 6–120",
    "Invalid template layout: field {{index}} align must be left, center or right":
      "Layout template tidak valid: align field {{index}} harus left, center, atau right",
    "Certificate template not found": "Template sertifikat tidak ditemukan",
    "Ticket not found": "Tiket tidak ditemukan",
    "Ticket is revoked and cannot receive a certificate":
      "Tiket telah dicabut dan tidak dapat menerima sertifikat",
    "Ticket already has a certificate": "Tiket sudah memiliki sertifikat",
    "Invalid params: ticket has no holder name": "Parameter tidak valid: tiket tidak memiliki nama pemegang",
    "Could not allocate a certificate number": "Tidak dapat mengalokasikan nomor sertifikat",
    "Certificate not found": "Sertifikat tidak ditemukan",
    "Invalid params: id or certNo is required": "Parameter tidak valid: id atau certNo wajib diisi",
  },
  support: {
    "Invalid params: cursor is malformed": "Parameter tidak valid: cursor rusak",
    "Support category not found": "Kategori dukungan tidak ditemukan",
    "Event not found": "Acara tidak ditemukan",
    "Product not found": "Produk tidak ditemukan",
    "Invoice not found": "Faktur tidak ditemukan",
    "Could not allocate a ticket number": "Tidak dapat mengalokasikan nomor tiket",
    "Members cannot send internal notes": "Member tidak dapat mengirim catatan internal",
    "Ticket not found": "Tiket tidak ditemukan",
    "Assignee user not found": "Pengguna yang ditugaskan tidak ditemukan",
    "You can only view your own tickets": "Anda hanya dapat melihat tiket Anda sendiri",
    "You can only reply to your own tickets": "Anda hanya dapat membalas tiket Anda sendiri",
    "Authentication required": "Autentikasi diperlukan",
    "Missing grant: {{grant}}": "Grant tidak dimiliki: {{grant}}",
  },
  commerce: {
    "Invalid params: cursor is malformed": "Parameter tidak valid: cursor rusak",
    "Product not found": "Produk tidak ditemukan",
    "Product is not active": "Produk tidak aktif",
    "Insufficient stock for this product": "Stok produk ini tidak mencukupi",
    "Order must contain at least one item": "Pesanan harus berisi setidaknya satu item",
    "Invalid params: quantity must be at least 1": "Parameter tidak valid: kuantitas minimal 1",
    "Could not allocate an order number": "Tidak dapat mengalokasikan nomor pesanan",
    "Order not found": "Pesanan tidak ditemukan",
    "Invoice not found": "Faktur tidak ditemukan",
    "Invoice must contain at least one line": "Faktur harus berisi setidaknya satu baris",
    "Invalid params: unitPrice must be >= 0": "Parameter tidak valid: unitPrice minimal 0",
    "Invalid params: tax rate must be 0–10000 basis points":
      "Parameter tidak valid: tarif pajak harus 0–10000 basis poin",
    "Payment exceeds the outstanding balance": "Pembayaran melebihi sisa tagihan",
    "Invoice is void and cannot accept payments":
      "Faktur telah dibatalkan dan tidak dapat menerima pembayaran",
    "You can only view your own invoices": "Anda hanya dapat melihat faktur Anda sendiri",
    "Authentication required": "Autentikasi diperlukan",
    "Missing grant: {{grant}}": "Grant tidak dimiliki: {{grant}}",
    "Invalid params: items must be an array": "Parameter tidak valid: items harus berupa array",
    "Invalid params: lines must be an array": "Parameter tidak valid: lines harus berupa array",
    "Invalid params: dueAt must be an ISO date": "Parameter tidak valid: dueAt harus berupa tanggal ISO",
    "SKU already in use": "SKU sudah digunakan",
  },
};

/**
 * Translates a source key with an optional translator, interpolating named
 * `{{name}}` variables. Without a translator the key itself is returned
 * (interpolated), which is exactly the gettext fallback behaviour.
 * @param t - module translator, or `undefined` for the raw source key.
 * @param key - English source key; must be listed in {@link MODULE_TRANSLATION_KEYS}.
 * @param vars - values for `{{name}}` placeholders.
 * @returns the translated string.
 */
export function msg(t: Translator | undefined, key: string, vars?: Record<string, string | number>): string {
  if (!t) {
    return interpolateVars(key, vars);
  }
  return t.translate(key, vars);
}

/** A translator with no layers: every key falls back to its English source key. */
export function fallbackTranslator(): Translator {
  return createTranslator({});
}

/** File-bundle cache (bundle files change only on deploy; DB overrides are never cached). */
const bundleCache = new Map<string, TranslationBundle>();

/**
 * Reads one `<locale>.json` bundle, keeping only string → string entries.
 * @param dir - directory holding the bundle.
 * @param locale - ISO 639-1 locale, e.g. `id`.
 * @returns the bundle, or an empty bundle when the file is missing or malformed.
 */
async function loadBundleFile(dir: string, locale: string): Promise<TranslationBundle> {
  const cacheKey = `${dir}:${locale}`;
  const cached = bundleCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  let bundle: TranslationBundle = {};
  try {
    const file = Bun.file(join(dir, `${locale}.json`));
    if (await file.exists()) {
      const parsed: unknown = await file.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof value === "string") {
            bundle[key] = value;
          }
        }
      }
    }
  } catch {
    bundle = {};
  }
  bundleCache.set(cacheKey, bundle);
  return bundle;
}

/**
 * Loads the DB override layer for one module domain: `translations` rows for
 * the domain plus `core`, in the requested locale and the default locale.
 * Module-domain rows win over `core` rows for the same source key.
 * @param db - open database.
 * @param domain - module domain to scope the lookup to.
 * @param locale - requested locale (ISO 639-1).
 * @param defaultLocale - fallback locale (ISO 639-1).
 * @returns a per-locale dictionary for `createTranslator`'s `dbOverrides`.
 */
export async function loadDbOverrides(
  db: Db,
  domain: ModuleI18nDomain,
  locale: string,
  defaultLocale: string,
): Promise<TranslationDictionary> {
  const rows = await db.sql`SELECT locale, domain, context, source_key, value FROM translations
    WHERE domain IN (${domain}, 'core') AND locale IN (${locale}, ${defaultLocale})`;
  const dict: TranslationDictionary = {};
  // Core rows first so module-domain rows overwrite them for the same key.
  const ordered = [...(rows as Record<string, unknown>[])].sort((a, b) =>
    String(a.domain) === "core" ? -1 : String(b.domain) === "core" ? 1 : 0,
  );
  for (const row of ordered) {
    const loc = String(row.locale);
    const key = String(row.context)
      ? `${String(row.context)}␄${String(row.source_key)}`
      : String(row.source_key);
    const bucket = dict[loc];
    if (bucket) {
      bucket[key] = String(row.value);
    } else {
      dict[loc] = { [key]: String(row.value) };
    }
  }
  return dict;
}

/** Inputs for {@link loadModuleTranslator}. */
export interface ModuleTranslatorOptions {
  /** Requested locale (ISO 639-1); falls back to `defaultLocale`. */
  locale: string;
  /** Fallback locale (ISO 639-1), normally the site `defaultLocale`. */
  defaultLocale: string;
  /** Module domain whose overrides apply. */
  domain: ModuleI18nDomain;
  /** Themes directory (from process config); core bundles live in `<themesDir>/../locales`. */
  themesDir: string;
  /** Active theme slug; its bundle lives in `<themesDir>/<slug>/locales`. */
  themeSlug: string;
}

/**
 * Builds a translator for one module following DB override → theme bundle →
 * core bundle → English source key. DB overrides are read fresh on every
 * call so an admin edit applies immediately; file bundles are cached.
 * @param db - open database.
 * @param opts - locale, domain and bundle locations.
 * @returns a translator bound to those layers.
 */
export async function loadModuleTranslator(db: Db, opts: ModuleTranslatorOptions): Promise<Translator> {
  const localesDir = join(opts.themesDir, "..", "locales");
  const themeDir = join(opts.themesDir, opts.themeSlug);
  const locales = [...new Set([opts.locale, opts.defaultLocale])];
  const core: TranslationDictionary = {};
  const theme: TranslationDictionary = {};
  for (const locale of locales) {
    // Built-in `id` defaults for this module sit under the file bundles, so
    // `locales/id.json` / theme `id.json` win when Worker A adds the same keys.
    core[locale] = {
      ...(locale === "id" ? MODULE_TRANSLATIONS_ID[opts.domain] : {}),
      ...(await loadBundleFile(localesDir, locale)),
    };
    theme[locale] = await loadBundleFile(join(themeDir, "locales"), locale);
  }
  return createTranslator({
    locale: opts.locale,
    defaultLocale: opts.defaultLocale,
    coreBundle: core,
    themeBundle: theme,
    dbOverrides: await loadDbOverrides(db, opts.domain, opts.locale, opts.defaultLocale),
  });
}

/**
 * Resolves the caller's personal locale (`preferred_locale` on their identity
 * row), falling back to the site default.
 * @param db - open database.
 * @param scope - caller identity scope.
 * @param ownerId - caller owner id.
 * @param defaultLocale - site default locale (ISO 639-1).
 * @returns a validated ISO 639-1 locale tag.
 */
export async function callerLocale(
  db: Db,
  scope: "users" | "members",
  ownerId: string,
  defaultLocale: string,
): Promise<string> {
  const rows =
    scope === "users"
      ? await db.sql`SELECT preferred_locale FROM users WHERE id = ${ownerId}`
      : await db.sql`SELECT preferred_locale FROM members WHERE id = ${ownerId}`;
  const locale = String((rows[0] as Record<string, unknown> | undefined)?.preferred_locale ?? "");
  return /^[a-z]{2}(-[A-Z]{2})?$/.test(locale) ? locale : defaultLocale;
}

/** Inputs for {@link resetModuleTranslation}. */
export interface ResetTranslationInput {
  /** Locale of the override to reset (ISO 639-1). */
  locale: string;
  /** Module domain the override belongs to. */
  domain: ModuleI18nDomain;
  /** English source key whose override is reset. */
  sourceKey: string;
  /** Gettext context of the override, or `""` for context-free keys. */
  context?: string | undefined;
}

/**
 * Resets one translation override for these modules to its shipped default:
 * restores the row's `value` to `default_value` and clears `is_override`,
 * exactly the storage operation the Translations manager's
 * `translation.reset` performs (module keys live under domain `core`, with
 * module-domain rows also honored when present). The row is never deleted,
 * so the default survives the reset; the RPC wiring belongs to that manager.
 * @param db - open database.
 * @param input - locale, module domain and source key to reset.
 * @returns `true` when an override row was reset, `false` when no row existed.
 * @throws `invalidParams` when the source key is not one of this module's
 * catalog keys.
 */
export async function resetModuleTranslation(db: Db, input: ResetTranslationInput): Promise<boolean> {
  if (!(MODULE_TRANSLATION_KEYS[input.domain] as readonly string[]).includes(input.sourceKey)) {
    throw new RpcError(RPC_ERRORS.invalidParams, "Invalid params: sourceKey is not a module key", {
      field: "sourceKey",
    });
  }
  // Only an actual override counts as reset: SQLite counts matched rows on UPDATE,
  // so a second reset of an already-default row must report `false`.
  const existing = await db.sql`SELECT is_override FROM translations
    WHERE locale = ${input.locale} AND domain IN ('core', ${input.domain})
      AND context = ${input.context ?? ""} AND source_key = ${input.sourceKey}`;
  const row = existing[0] as Record<string, unknown> | undefined;
  if (!row || Number(row.is_override) !== 1) {
    return false;
  }
  await db.sql`UPDATE translations SET value = default_value, is_override = 0,
      updated_at = ${toDbTime(new Date())}
    WHERE locale = ${input.locale} AND domain IN ('core', ${input.domain})
      AND context = ${input.context ?? ""} AND source_key = ${input.sourceKey}`;
  return true;
}
