/**
 * Gettext-style i18n core shared by the server renderer, the translation manager and the tests:
 * BCP 47 tag validation, layered catalog merging (`db > theme > core > default`), ICU-lite
 * interpolation, English plural rules and `.po` / JSON catalog serialization.
 */

/** A parsed gettext message: singular form, optional plural form and optional disambiguating context. */
export interface CatalogMessage {
  msgid: string;
  msgid_plural?: string | undefined;
  msgctxt?: string | undefined;
  msgstr: string;
  msgstr_plural?: string | undefined;
}

/** One locale's messages keyed by `context \u0001 msgid`. */
export type Catalog = Record<string, string>;

/** Two-level catalog: locale → entry key → translated string (plural entries use the `key\u0000plural` suffix). */
export type LocaleCatalogs = Record<string, Record<string, string>>;

/** Separator between the gettext context and the message id inside a catalog key. */
export const CTX_SEP = "\u0001";

/** Suffix marking the plural variant of a catalog entry. */
export const PLURAL_SUFFIX = "\u0000plural";

/** Builds the catalog entry key for a lookup. */
export const entryKey = (context: string, msgid: string): string =>
  context ? `${context}${CTX_SEP}${msgid}` : msgid;

/** Strict BCP 47 shape used everywhere a locale is accepted (`en`, `id`, `pt-BR`, `zh-Hans-CN`). */
export const LOCALE_PATTERN = /^[a-z]{2,3}(?:-[A-Z][a-zA-Z]{1,3})?(?:-[A-Z]{2})?$/;

/** Returns true when `tag` is a supported language tag. */
export const isLocale = (tag: unknown): tag is string =>
  typeof tag === "string" && LOCALE_PATTERN.test(tag) && tag.length <= 11;

/**
 * Validates a proposed locale list.
 * @returns an error message, or `null` when every tag is valid and unique.
 */
export function validateLocales(tags: readonly string[]): string | null {
  if (tags.length === 0 || tags.length > 32) return "Must list between 1 and 32 locales.";
  const seen = new Set<string>();
  for (const tag of tags) {
    if (!isLocale(tag)) return `"${tag}" is not a valid language tag (e.g. en, id, pt-BR).`;
    if (seen.has(tag)) return `Duplicate locale "${tag}".`;
    seen.add(tag);
  }
  return null;
}

/**
 * Resolves the best enabled locale for an `Accept-Language` header.
 * Quality values are honored; a region mismatch falls back to the language prefix
 * (`id-ID` matches `id`). Returns `fallback` when nothing matches.
 */
export function negotiateLocale(header: string | null, enabled: readonly string[], fallback: string): string {
  if (!header) return fallback;
  const wanted = header
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const q = Number(/(?:^|;)q=([\d.]+)/.exec(params.join(";"))?.[1] ?? "1");
      return { tag: (tag ?? "").toLowerCase(), q: Number.isFinite(q) ? q : 0 };
    })
    .filter((w) => w.tag.length > 0 && w.q > 0)
    .sort((a, b) => b.q - a.q);
  const byExact = new Map(enabled.map((l) => [l.toLowerCase(), l]));
  const byBase = new Map(enabled.map((l) => [l.split("-")[0]?.toLowerCase() ?? "", l]));
  for (const want of wanted) {
    if (want.tag === "*") return fallback;
    const exact = byExact.get(want.tag);
    if (exact) return exact;
    const base = byBase.get(want.tag.split("-")[0] ?? "");
    if (base) return base;
  }
  return fallback;
}

const INTERPOLATE = /\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g;

/**
 * Substitutes `{{name}}` placeholders from `variables`; missing keys keep their placeholder so a
 * translator typo never swallows context. Result is plain text — templates that emit HTML must
 * pre-escape their variables.
 */
export function interpolate(template: string, variables: Record<string, unknown>): string {
  return template.replace(INTERPOLATE, (_all, key: string) => {
    const value = variables[key];
    return value === undefined || value === null ? `{{${key}}}` : String(value);
  });
}

/** English plural rule (one vs. other), matching the two-form gettext model used throughout. */
export const pluralIndex = (count: number): number => (count === 1 ? 0 : 1);

/** Selects the singular or plural source form for a count. */
export const pluralForm = (singular: string, _plural: string, count: number): string =>
  pluralIndex(count) === 0 ? singular : _plural;

/** Looks a message up in one catalog layer, honoring context and the requested plural form. */
function lookupLayer(catalog: Catalog | undefined, key: string, wantPlural: boolean): string | undefined {
  if (!catalog) return undefined;
  return wantPlural ? catalog[`${key}${PLURAL_SUFFIX}`] : catalog[key];
}

/** A translator bound to one locale with its merged catalogs and fallback locale. */
export interface Translator {
  /** Effective locale after fallback resolution. */
  readonly locale: string;
  /** Translates `msgid`, interpolating `{{vars}}`; falls through layers then to the raw key. */
  __(msgid: string, vars?: Record<string, unknown>, context?: string): string;
  /** Plural-aware translation; picks the form via {@link pluralIndex}, then interpolates. */
  _n(singular: string, plural: string, count: number, vars?: Record<string, unknown>, context?: string): string;
}

/** Options for {@link createTranslator}. */
export interface TranslatorOptions {
  /** Merged catalogs per locale, already resolved through the layer hierarchy. */
  catalogs: Record<string, Catalog>;
  /** Requested locale; silently degrades to `fallback` when no catalog exists. */
  locale: string;
  /** Last-resort locale before returning raw source keys. */
  fallback: string;
}

/**
 * Creates a locale-bound translator. Resolution order per lookup: requested locale catalog →
 * fallback locale catalog → raw source key (with interpolation applied to whatever was found).
 */
export function createTranslator(options: TranslatorOptions): Translator {
  const locale = options.catalogs[options.locale] !== undefined ? options.locale : options.fallback;
  const resolve = (key: string, wantPlural: boolean): [string, boolean] => {
    for (const loc of [locale, options.fallback]) {
      const hit = lookupLayer(options.catalogs[loc], key, wantPlural);
      if (hit !== undefined) return [hit, true];
    }
    return ["", false];
  };
  return {
    locale,
    __(msgid, vars = {}, context = "") {
      const [value, found] = resolve(entryKey(context, msgid), false);
      return interpolate(found ? value : msgid, vars);
    },
    _n(singular, plural, count, vars = {}, context = "") {
      const key = entryKey(context, singular);
      const wantPlural = pluralIndex(count) === 1;
      const [value, found] = resolve(key, wantPlural);
      const template = found ? value : pluralForm(singular, plural, count);
      return interpolate(template, { ...vars, count });
    },
  };
}

/** Escapes a gettext string for inclusion in a quoted `.po` field. */
const poEscape = (s: string): string => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");

/** Unescapes a quoted `.po` field value. */
const poUnescape = (s: string): string =>
  s.replace(/\\(["\\nt])/g, (_all, c: string) => (c === "n" ? "\n" : c));

/** Serializes messages of one locale as a GNU gettext `.po` catalog. */
export function catalogToPo(domain: string, locale: string, messages: CatalogMessage[]): string {
  const head = [
    'msgid ""',
    'msgstr ""',
    `"Project-Id-Version: ${poEscape(domain)}\\n"`,
    `"MIME-Version: 1.0\\n"`,
    `"Content-Type: text/plain; charset=UTF-8\\n"`,
    `"Content-Transfer-Encoding: 8bit\\n"`,
    `"Language: ${locale}\\n"`,
    "",
  ].join("\n");
  const blocks = messages.map((m) => {
    const lines: string[] = [];
    if (m.msgctxt) lines.push(`msgctxt "${poEscape(m.msgctxt)}"`);
    lines.push(`msgid "${poEscape(m.msgid)}"`);
    if (m.msgid_plural) lines.push(`msgid_plural "${poEscape(m.msgid_plural)}"`);
    if (m.msgid_plural) {
      lines.push(`msgstr[0] "${poEscape(m.msgstr)}"`);
      lines.push(`msgstr[1] "${poEscape(m.msgstr_plural ?? m.msgstr)}"`);
    } else {
      lines.push(`msgstr "${poEscape(m.msgstr)}"`);
    }
    return lines.join("\n");
  });
  return `${head}\n${blocks.join("\n\n")}\n`;
}

/**
 * Parses a `.po` catalog into messages. Continuation lines and fuzzy markers are handled;
 * untranslated entries (`msgstr ""`) are skipped so imports never wipe existing values.
 * @throws on structurally invalid input.
 */
export function parsePo(source: string): CatalogMessage[] {
  const messages: CatalogMessage[] = [];
  let current: Partial<CatalogMessage> & { pluralTargets?: Record<number, string> } = {};
  let field: "msgid" | "msgid_plural" | "msgctxt" | "msgstr" | null = null;
  let targetIndex = 0;
  const flush = () => {
    const targets = current.pluralTargets;
    const msgstr = targets ? (targets[0] ?? "") : (current.msgstr ?? "");
    const msgstrPlural = targets ? (targets[1] ?? "") : undefined;
    if (current.msgid && msgstr)
      messages.push({
        msgid: current.msgid,
        ...(current.msgid_plural ? { msgid_plural: current.msgid_plural } : {}),
        ...(current.msgctxt ? { msgctxt: current.msgctxt } : {}),
        msgstr,
        ...(msgstrPlural !== undefined ? { msgstr_plural: msgstrPlural } : {}),
      });
    current = {};
    field = null;
  };
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const continuation = /^"((?:[^"\\]|\\.)*)"$/.exec(line);
    if (continuation && field) {
      const chunk = poUnescape(continuation[1] ?? "");
      if (field === "msgstr") current.pluralTargets![targetIndex] = (current.pluralTargets?.[targetIndex] ?? "") + chunk;
      else current[field] = (current[field] ?? "") + chunk;
      continue;
    }
    const kv = /^(msgctxt|msgid_plural|msgid|msgstr)(?:\[(\d+)\])?\s+"((?:[^"\\]|\\.)*)"$/.exec(line);
    if (!kv) {
      if (/^(fuzzy|python-format)/.test(line)) continue;
      throw new Error(`Invalid .po line: ${rawLine.slice(0, 60)}`);
    }
    const key = kv[1] as "msgctxt" | "msgid_plural" | "msgid" | "msgstr";
    const value = poUnescape(kv[3] ?? "");
    if (key === "msgstr") {
      if (current.msgid === undefined || current.msgstr !== undefined || current.pluralTargets) flush();
      targetIndex = Number(kv[2] ?? 0);
      current.pluralTargets = current.pluralTargets ?? {};
      current.pluralTargets[targetIndex] = value;
      field = "msgstr";
    } else {
      if (key === "msgid" && (current.msgid !== undefined || current.pluralTargets)) flush();
      current[key] = value;
      field = key;
    }
  }
  flush();
  return messages.filter((m) => m.msgid);
}

/** Converts flat catalogs (entry key → string) into sorted `.po` messages for export. */
export function catalogMessages(catalog: Record<string, string>): CatalogMessage[] {
  const byKey = new Map<string, CatalogMessage>();
  for (const [key, value] of Object.entries(catalog)) {
    if (key.endsWith(PLURAL_SUFFIX)) continue;
    const [context, msgid] = key.split(CTX_SEP);
    const plural = catalog[`${key}${PLURAL_SUFFIX}`];
    byKey.set(key, {
      msgid: msgid ?? key,
      ...(context ? { msgctxt: context } : {}),
      ...(plural !== undefined ? { msgid_plural: "", msgstr_plural: plural } : {}),
      msgstr: value,
    });
  }
  return [...byKey.values()].sort((a, b) => a.msgid.localeCompare(b.msgid));
}

/** Serializes a locale catalog as the `{ "entries": { key: value } }` JSON bundle format. */
export const catalogToJson = (locale: string, catalog: Record<string, string>): string =>
  JSON.stringify({ locale, entries: catalog }, null, 2);

/**
 * Parses a JSON locale bundle written by {@link catalogToJson} or a plain
 * `{ locale: string, entries: Record<string,string> }` map. Unknown shapes are rejected.
 */
export function parseJsonCatalog(source: unknown): { locale?: string; entries: Record<string, string> } {
  if (typeof source !== "object" || source === null || Array.isArray(source))
    throw new Error("Catalog must be a JSON object.");
  const obj = source as Record<string, unknown>;
  const entries = obj.entries;
  if (typeof entries !== "object" || entries === null || Array.isArray(entries))
    throw new Error('Catalog must contain an "entries" object.');
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(entries)) if (typeof v === "string") clean[k] = v;
  return { ...(typeof obj.locale === "string" ? { locale: obj.locale } : {}), entries: clean };
}

/**
 * Merges catalog layers for one locale (later arguments win), producing the flat
 * `entry key → string` map consumed by {@link createTranslator}.
 */
export function mergeLayers(...layers: (Record<string, string> | undefined)[]): Catalog {
  const merged: Catalog = {};
  for (const layer of layers) if (layer) Object.assign(merged, layer);
  return merged;
}
