/** Idempotent install data: system roles with their grants, one row per module, the default
 * locale/timezone settings on a fresh install, and core id/en translations. */

import { DEFAULT_SETTINGS, MODULE_KEYS } from "../../shared/settings";
import { SYSTEM_ROLES } from "../auth/rbac";
import { sanitizeHtml } from "../content/sanitize";
import { indexEntity, SEARCH_FIELD_WEIGHTS } from "../content/search-index";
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
  if (toNumber(rows[0]?.total) !== 0) {
    return;
  }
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

/** One seeded public page: canonical copy in the default locale (`id`), plus the English copy. */
interface SeedPage {
  slug: string;
  titleId: string;
  titleEn: string;
  excerptId: string;
  excerptEn: string;
  bodyId: string;
  bodyEn: string;
}

/**
 * Short generic copy for the pages linked from the top navigation and the footer
 * (`/page/about-the-alumni-association`, `/page/code-of-conduct`,
 * `/page/privacy-policy`). The wording is a placeholder the association should
 * replace with its real copy in the panel; it only guarantees the linked pages
 * exist instead of 404ing.
 */
const SEED_PAGES: readonly SeedPage[] = [
  {
    slug: "about-the-alumni-association",
    titleId: "Tentang Ikatan Alumni",
    titleEn: "About the Alumni Association",
    excerptId: "Ikatan Alumni dari Alumni Grad menghubungkan alumni di seluruh dunia.",
    excerptEn: "The Alumni Grad Alumni Association connects graduates around the world.",
    bodyId:
      "<p>Ikatan Alumni dari Alumni Grad menghubungkan para alumni — di mana pun karier mereka membawa. Kami menjaga tali silaturahmi antarangkatan, mendukung mahasiswa melalui mentoring dan beasiswa, serta merayakan pencapaian komunitas.</p><p>Setiap lulusan adalah bagian dari komunitas ini seumur hidup.</p>",
    bodyEn:
      "<p>The Alumni of Grad Alumni Association connects graduates — wherever their careers take them. We keep cohorts in touch, support students through mentoring and scholarships, and celebrate what our community achieves.</p><p>Every graduate is a member of this community for life.</p>",
  },
  {
    slug: "code-of-conduct",
    titleId: "Kode Etik",
    titleEn: "Code of Conduct",
    excerptId: "Perilaku yang kami harapkan dari setiap anggota komunitas Alumni Grad.",
    excerptEn: "The behaviour we expect from every member of the Alumni Grad community.",
    bodyId:
      "<p>Setiap anggota komunitas Alumni Grad — alumni, mahasiswa, dan staf — diharapkan bersikap hormat, jujur, dan inklusif. Kami tidak menoleransi pelecehan, diskriminasi, atau perilaku yang merugikan orang lain.</p><p>Pelanggaran terhadap kode etik ini dapat ditindaklanjuti oleh pengurus, termasuk pencabutan akses ke layanan komunitas.</p>",
    bodyEn:
      "<p>Every member of the Alumni Grad community — alumni, students, and staff — is expected to act with respect, honesty, and inclusion. We do not tolerate harassment, discrimination, or behaviour that harms others.</p><p>Breaches of this code may be followed up by the association, including removal of access to community services.</p>",
  },
  {
    slug: "privacy-policy",
    titleId: "Kebijakan Privasi",
    titleEn: "Privacy Policy",
    excerptId: "Bagaimana Alumni Grad mengumpulkan, menggunakan, dan melindungi data Anda.",
    excerptEn: "How Alumni Grad collects, uses, and protects your data.",
    bodyId:
      "<p>Alumni Grad mengumpulkan data yang Anda berikan saat mendaftar dan menggunakan layanan kami, untuk menjalankan komunitas alumni dan memberi tahu Anda tentang acara serta pengumuman.</p><p>Kami tidak menjual data pribadi Anda. Anda dapat meminta salinan atau penghapusan data Anda dengan menghubungi pengurus.</p>",
    bodyEn:
      "<p>Alumni Grad collects the data you provide when you register and use our services, to run the alumni community and keep you informed about events and announcements.</p><p>We do not sell your personal data. You can request a copy or deletion of your data by contacting the association.</p>",
  },
];

/**
 * Inserts the public pages in {@link SEED_PAGES} when no `page` article uses the
 * slug yet, plus their English `content_translations` rows. An admin-edited or
 * hand-created page with the same slug is never overwritten.
 *
 * The canonical `articles` row carries the default-locale (`id`) copy, because
 * public rendering reads `articles` directly today; `content_translations`
 * has no resolver in the codebase yet (schema only, migration 0002), so the
 * English rows are stored in the sanctioned shape for that resolver to pick
 * up — `/en/page/<slug>` renders the `id` copy until then.
 * @param db - open database.
 */
async function seedPublicPages(db: Db): Promise<void> {
  const now = toDbTime(new Date());
  for (const page of SEED_PAGES) {
    const found: { id: string }[] =
      await db.sql`SELECT id FROM articles WHERE article_type = 'page' AND slug = ${page.slug}`;
    let id = found[0]?.id;
    if (!id) {
      id = newId();
      const body = await sanitizeHtml(page.bodyId);
      await db.sql`INSERT INTO articles (id, article_type, title, slug, excerpt, body, status, author_id,
          seo_title, seo_description, canonical_url, noindex, published_at, created_at, updated_at)
        VALUES (${id}, 'page', ${page.titleId}, ${page.slug}, ${page.excerptId}, ${body}, 'published', ${null},
          ${page.titleId}, ${page.excerptId}, ${null}, 0, ${now}, ${now}, ${now})`;
      // Keep the portable FTS index in step, exactly as `saveArticle` does.
      await indexEntity(db, "article", id, [
        { text: page.titleId, weight: SEARCH_FIELD_WEIGHTS.title },
        { text: page.excerptId, weight: SEARCH_FIELD_WEIGHTS.excerpt },
        { text: body, weight: SEARCH_FIELD_WEIGHTS.body },
      ]);
    }
    const translated: { id: string }[] = await db.sql`SELECT id FROM content_translations
      WHERE entity_type = 'page' AND entity_id = ${id} AND locale = 'en'`;
    if (!translated[0]) {
      const bodyEn = await sanitizeHtml(page.bodyEn);
      await db.sql`INSERT INTO content_translations (id, entity_type, entity_id, locale, title, slug,
          excerpt, body_html, seo_meta) VALUES (${newId()}, 'page', ${id}, 'en', ${page.titleEn},
          ${page.slug}, ${page.excerptEn}, ${bodyEn}, ${null})`;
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
      if (!found[0]) {
        await tx`INSERT INTO roles (id, slug, name, is_system) VALUES (${id}, ${slug}, ${role.name}, 1)`;
      }
      const existing: { grant_key: string }[] =
        await tx`SELECT grant_key FROM role_grants WHERE role_id = ${id}`;
      const have = new Set(existing.map((g) => g.grant_key));
      for (const grant of role.grants) {
        if (!have.has(grant)) {
          await tx`INSERT INTO role_grants (role_id, grant_key) VALUES (${id}, ${grant})`;
        }
      }
    }
  });
  const store = new SettingsStore(db);
  const modules = await store.modules();
  const rows: { module_key: string }[] = await db.sql`SELECT module_key FROM modules`;
  const present = new Set(rows.map((r) => r.module_key));
  for (const key of MODULE_KEYS) {
    if (!present.has(key)) {
      await store.setModule(key, modules[key]);
    }
  }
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
  await seedPublicPages(db);
}
