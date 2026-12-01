/** Idempotent install data: system roles with their grants, one row per module, the default
 * locale/timezone settings on a fresh install, and core id/en translations. */

import { DEFAULT_SETTINGS, MODULE_KEYS } from "../../shared/settings";
import { SYSTEM_ROLES } from "../auth/rbac";
import { SettingsStore } from "../settings-store";
import { type Db, newId, toDbTime, toNumber } from "./index";

/** One core UI string with its Indonesian and English translations (domain `core`). */
interface CoreTranslation {
  domain: string;
  context: string;
  sourceKey: string;
  idText: string;
  enText: string;
}

/**
 * Core UI strings seeded into `translations` (migration 0002). Admin edits and theme
 * overrides take precedence at lookup time; seeding only fills an empty table.
 */
const CORE_TRANSLATIONS: readonly CoreTranslation[] = [
  { domain: "core", context: "", sourceKey: "nav.home", idText: "Beranda", enText: "Home" },
  { domain: "core", context: "", sourceKey: "nav.articles", idText: "Artikel", enText: "Articles" },
  { domain: "core", context: "", sourceKey: "nav.events", idText: "Acara", enText: "Events" },
  { domain: "core", context: "", sourceKey: "nav.agenda", idText: "Agenda", enText: "Agenda" },
  {
    domain: "core",
    context: "",
    sourceKey: "nav.announcements",
    idText: "Pengumuman",
    enText: "Announcements",
  },
  { domain: "core", context: "", sourceKey: "auth.sign_in", idText: "Masuk", enText: "Sign in" },
  { domain: "core", context: "", sourceKey: "auth.sign_out", idText: "Keluar", enText: "Sign out" },
  { domain: "core", context: "", sourceKey: "common.search", idText: "Cari", enText: "Search" },
  {
    domain: "core",
    context: "",
    sourceKey: "common.read_more",
    idText: "Baca selengkapnya",
    enText: "Read more",
  },
  {
    domain: "core",
    context: "",
    sourceKey: "common.welcome_back",
    idText: "Selamat datang kembali",
    enText: "Welcome back",
  },
  {
    domain: "core",
    context: "",
    sourceKey: "events.register",
    idText: "Daftar acara",
    enText: "Register for event",
  },
  {
    domain: "core",
    context: "",
    sourceKey: "agenda.upcoming",
    idText: "Agenda mendatang",
    enText: "Upcoming agenda",
  },
  {
    domain: "core",
    context: "",
    sourceKey: "footer.copyright",
    idText: "Hak cipta dilindungi",
    enText: "All rights reserved",
  },
  { domain: "core", context: "", sourceKey: "common.loading", idText: "Memuat…", enText: "Loading…" },
];

/**
 * Inserts the core id/en translation pairs when the `translations` table is empty.
 * Returns silently when migration 0002 has not been applied yet (no `translations` table),
 * and never overwrites existing rows, so admin edits survive re-seeding.
 * @param db - open database.
 */
async function seedCoreTranslations(db: Db): Promise<void> {
  let rows: { total: unknown }[];
  try {
    rows = await db.sql`SELECT COUNT(*) AS total FROM translations`;
  } catch {
    return;
  }
  if (toNumber(rows[0]?.total) !== 0) return;
  const now = toDbTime(new Date());
  for (const entry of CORE_TRANSLATIONS) {
    for (const [locale, value] of [
      ["id", entry.idText],
      ["en", entry.enText],
    ] as const) {
      await db.sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at) VALUES (${newId()}, ${locale}, ${entry.domain}, ${entry.context}, ${entry.sourceKey}, ${value}, ${value}, 0, ${now})`;
    }
  }
}

/**
 * Inserts missing system roles, grants and module rows, seeds the default locale/timezone
 * settings on a fresh install, and seeds core translations when the table is empty.
 * Existing rows (including admin edits to custom roles, settings or translations) are
 * left untouched.
 */
export async function seed(db: Db): Promise<void> {
  await db.sql.begin(async (tx) => {
    for (const [slug, role] of Object.entries(SYSTEM_ROLES)) {
      const found: { id: string }[] = await tx`SELECT id FROM roles WHERE slug = ${slug}`;
      const id = found[0]?.id ?? newId();
      if (!found[0])
        await tx`INSERT INTO roles (id, slug, name, is_system) VALUES (${id}, ${slug}, ${role.name}, 1)`;
      const existing: { grant_key: string }[] =
        await tx`SELECT grant_key FROM role_grants WHERE role_id = ${id}`;
      const have = new Set(existing.map((g) => g.grant_key));
      for (const grant of role.grants)
        if (!have.has(grant)) await tx`INSERT INTO role_grants (role_id, grant_key) VALUES (${id}, ${grant})`;
    }
  });
  const store = new SettingsStore(db);
  const modules = await store.modules();
  const rows: { module_key: string }[] = await db.sql`SELECT module_key FROM modules`;
  const present = new Set(rows.map((r) => r.module_key));
  for (const key of MODULE_KEYS) if (!present.has(key)) await store.setModule(key, modules[key]);
  // Locale/timezone settings: seed only on a fresh install (no settings rows at all), so a
  // saved admin value is never overwritten. Stored values merge over these same defaults.
  const settingRows: { setting_key: string }[] = await db.sql`SELECT setting_key FROM settings`;
  if (settingRows.length === 0) {
    await store.update(
      {
        defaultTimezone: DEFAULT_SETTINGS.defaultTimezone,
        defaultLocale: DEFAULT_SETTINGS.defaultLocale,
        enabledLocales: DEFAULT_SETTINGS.enabledLocales,
        localeRoutingMode: DEFAULT_SETTINGS.localeRoutingMode,
      },
      null,
    );
  }
  await seedCoreTranslations(db);
}
