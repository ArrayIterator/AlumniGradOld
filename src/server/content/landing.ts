/**
 * Landing page builder: a drag-and-drop section/block JSON schema rendered through the
 * active theme. There is no dedicated `landing_pages` table in the baseline migration, so
 * the single landing page document is stored as JSON in the `settings` table under the
 * `landing_page` key (the same key-value store the settings module already uses).
 */
import { type Db, toDbTime } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import { translateModuleMessage } from "./careers";
import { sanitizeHtml } from "./sanitize";

/** Section types the builder understands. */
export const LANDING_SECTION_TYPES = ["hero", "features", "cta", "testimonials", "stats"] as const;
/** Landing section type. */
export type LandingSectionType = (typeof LANDING_SECTION_TYPES)[number];

/** One builder section: a known type plus its props. */
export interface LandingSection {
  type: LandingSectionType;
  props: Record<string, string | number | boolean | string[]>;
}

/** The stored landing page document. */
export interface LandingPage {
  slug: string;
  title: string;
  sections: LandingSection[];
  updatedAt: string | null;
}

/** Settings key holding the landing page JSON document. */
export const LANDING_SETTINGS_KEY = "landing_page";

/** Default empty landing page returned before anything is saved. */
export function defaultLandingPage(): LandingPage {
  return { slug: "home", title: "Home", sections: [], updatedAt: null };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isPropValue = (v: unknown): v is string | number | boolean | string[] =>
  typeof v === "string" ||
  typeof v === "number" ||
  typeof v === "boolean" ||
  (Array.isArray(v) && v.every((item) => typeof item === "string"));

/**
 * Validates raw input into landing sections, sanitizing every string prop value.
 * @param db - database handle, used only to resolve translated error messages.
 * @param input - untrusted caller input (expected to be an array of `{type, props}`).
 * @param locale - effective locale for error messages.
 * @returns the validated sections.
 * @throws `invalidParams` for a non-array payload, an unknown section type, a missing
 * `props` object, or a prop value of an unsupported shape.
 * @security String props pass through the HTML sanitizer, so `<script>`, `<iframe>` and
 * other dangerous markup are stripped on save and can never reach the theme renderer.
 */
export async function validateSections(db: Db, input: unknown, locale?: string): Promise<LandingSection[]> {
  if (!Array.isArray(input)) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      await translateModuleMessage(db, "landing.sections.notArray", locale),
      { field: "sections" },
    );
  }
  const sections: LandingSection[] = [];
  for (const [index, raw] of input.entries()) {
    if (
      !isPlainObject(raw) ||
      typeof raw.type !== "string" ||
      !LANDING_SECTION_TYPES.includes(raw.type as LandingSectionType)
    ) {
      throw new RpcError(
        RPC_ERRORS.invalidParams,
        await translateModuleMessage(db, "landing.sections.invalidType", locale, {
          index,
          types: LANDING_SECTION_TYPES.join(", "),
        }),
        { field: "sections" },
      );
    }
    if (!isPlainObject(raw.props)) {
      throw new RpcError(
        RPC_ERRORS.invalidParams,
        await translateModuleMessage(db, "landing.sections.invalidProps", locale, { index }),
        { field: "sections" },
      );
    }
    const props: Record<string, string | number | boolean | string[]> = {};
    for (const [key, value] of Object.entries(raw.props)) {
      if (!isPropValue(value)) {
        throw new RpcError(
          RPC_ERRORS.invalidParams,
          await translateModuleMessage(db, "landing.sections.invalidProp", locale, { index, key }),
          { field: "sections" },
        );
      }
      if (typeof value === "string") {
        props[key] = await sanitizeHtml(value);
      } else if (Array.isArray(value)) {
        props[key] = await Promise.all(value.map((item) => sanitizeHtml(item)));
      } else {
        props[key] = value;
      }
    }
    sections.push({ type: raw.type as LandingSectionType, props });
  }
  return sections;
}

/** Loads the stored landing page, or the default empty page when nothing was saved yet. */
export async function getLandingPage(db: Db): Promise<LandingPage> {
  const rows: { setting_value: string }[] = await db.sql`SELECT setting_value FROM settings
    WHERE setting_key = ${LANDING_SETTINGS_KEY}`;
  const raw = rows[0]?.setting_value;
  if (!raw) {
    return defaultLandingPage();
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed) || !Array.isArray(parsed.sections)) {
      return defaultLandingPage();
    }
    return {
      slug: typeof parsed.slug === "string" ? parsed.slug : "home",
      title: typeof parsed.title === "string" ? parsed.title : "Home",
      sections: (parsed.sections as LandingSection[]).filter((s) => isPlainObject(s)),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
    };
  } catch {
    return defaultLandingPage();
  }
}

/**
 * Validates and persists a landing page document.
 * @param locale - effective locale for error messages.
 * @returns the stored page.
 * @throws `invalidParams` when any section fails {@link validateSections}.
 */
export async function saveLandingPage(
  db: Db,
  input: { slug: string; title: string; sections: unknown },
  actorId: string | null,
  locale?: string,
): Promise<LandingPage> {
  const sections = await validateSections(db, input.sections, locale);
  const page: LandingPage = {
    slug: input.slug,
    title: input.title,
    sections,
    updatedAt: new Date().toISOString(),
  };
  const json = JSON.stringify(page);
  const now = toDbTime(new Date());
  const updated = await db.sql`UPDATE settings SET setting_value = ${json}, updated_by = ${actorId},
    updated_at = ${now} WHERE setting_key = ${LANDING_SETTINGS_KEY}`;
  if (updated.count === 0) {
    await db.sql`INSERT INTO settings (setting_key, setting_value, updated_by, updated_at)
      VALUES (${LANDING_SETTINGS_KEY}, ${json}, ${actorId}, ${now})`;
  }
  return page;
}

/** Resolved landing page ready for the theme renderer. */
export interface LandingRender {
  slug: string;
  title: string;
  sections: LandingSection[];
  /** Active theme slug the page renders under. */
  theme: string;
  /** Theme template file the renderer should resolve (`landing.hbs` → `page.hbs` → `singular.hbs`). */
  template: string;
  updatedAt: string | null;
}

/**
 * Resolves the stored page against the active theme.
 * @param activeTheme - theme slug from settings (e.g. `default`).
 * @returns the page plus the theme and template names; no HTML is produced here — the
 * `.hbs` theme renderer owns markup.
 */
export async function renderLandingPage(db: Db, activeTheme: string): Promise<LandingRender> {
  const page = await getLandingPage(db);
  return {
    slug: page.slug,
    title: page.title,
    sections: page.sections,
    theme: activeTheme,
    template: "landing",
    updatedAt: page.updatedAt,
  };
}
