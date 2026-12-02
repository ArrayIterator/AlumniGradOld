---
name: alumnigrad-architect
description: Core architecture, security invariants, database boundaries, theming rules, gettext-style i18n, ISO 8601 timezone governance, and coding standards for AlumniGrad (ArrayIterator/AlumniGrad). Always load and follow this skill before designing, scaffolding, or modifying any code, database schema, or UI in this repository.
---

# AlumniGrad — Architectural & Engineering Skill

**Repository:** `https://github.com/ArrayIterator/AlumniGrad`  
**Project:** AlumniGrad ("Alumni Grad - System To Connect Alumni & Educational Institution")  
**Slogan:** "Connecting Alumni"
**Branding:** https://github.com/ArrayIterator/assets/tree/main/projects/alumnigrad/images/README.md
**Palette**: https://github.com/ArrayIterator/assets/blob/main/projects/alumnigrad/images/README.md#palettes
---

## 1. Execution Workflow & Pre-Implementation Gate
1. **Inspect First:** Always inspect existing files, `package.json`, git history, and migrations in `ArrayIterator/AlumniGrad` before making changes.
2. **Phase 0 Gate (If Blueprint/Mockup Not Yet Approved):**
   - Before writing production backend execution logic or database drivers, ensure a **100% clickable & navigable UI mockup prototype** (covering public `.hbs` routes with locale & timezone display, `/portal` member self-service, and `/<custom_panel_slug>` internal dashboard including **Translations Management & Theme Translations** and **Timezone/ISO Settings**) plus the **Mermaid ERD & Portable ANSI SQL DDL** have been presented and explicitly approved by the user.
   - Once Phase 0 is approved, proceed directly to Phase 1 production implementation without re-asking.

---

## 2. Human-Crafted Code Quality, TSDoc & Testing Standards
- **Idiomatic Human Engineering (Zero AI Slop):** Write clean, pragmatic, maintainable TypeScript. Never generate redundant wrapper layers, placeholder `TODO` stubs, or filler comments restating obvious syntax.
- **Complete TSDoc / JSDoc:** Every exported module, class, type/interface, RPC handler, middleware, database adapter method, template resolver, i18n translator, timezone formatter, and utility MUST have crisp `/** ... */` doc comments documenting purpose, `@param`, `@returns`, `@throws`, and security invariants.
- **Strict TypeScript & Linting:** Enforce `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, consistent formatting (`../../biome.json`), and zero `any` leaks in public contracts.
- **Mandatory `bun test` Suite (`../../tests`):** Every core module or security rule MUST have automated unit/integration tests covering Argon2id policy, `users` vs `members` session isolation, custom panel slug regex, chunked upload integrity, `/attachments/<pub|priv>/...` signed URLs, `.hbs` template fallback resolution, `{{__}}` / `{{_n}}` / `{{_x}}` gettext-style helpers + DB translation overrides, ISO 8601 UTC serialization & IANA timezone formatting, categorized RPC (`domain.action`), MCP custom rules, QR ticket HMAC verification, and portable SQLite migrations.

---

## 3. Core Tech Stack, Rendering, i18n & ISO Timezone Architecture
- **100% Bun Native Runtime & Bundler:** Run TypeScript directly (`bun --hot` in dev, zero server compile step) listening on TCP or Unix domain socket (`/dev/shm/alumnigrad.sock`) behind Nginx. **NEVER use Vite or Next.js.**
- **ISO Standards & Timezone Governance (`ISO 8601`, `IANA TZ`, `ISO 639-1`, `ISO 3166-1`):**
  - **Reference Dataset:** Seed and validate the IANA timezone catalog (`../../src/shared/timezones.ts`) modeled after `https://gist.github.com/ArrayIterator/015b3bbb40828513d402e397105110e3` (including IANA identifier e.g. `Asia/Jakarta`, UTC offset string e.g. `+07:00`, region/city grouping, and runtime validation via `Intl.DateTimeFormat`).
  - **ISO 8601 UTC Storage & Wire Format:** All timestamps in database columns, JSON-RPC payloads, MCP responses, audit/system logs, and `.ics` calendar feeds MUST be stored and transmitted in strict **ISO 8601 UTC** (`YYYY-MM-DDTHH:mm:ss.sssZ`), and recurrence/retention intervals formatted using **ISO 8601 Durations** (`P7D`, `PT1H30M`).
  - **Hierarchical Timezone Resolution:** Superadmin configures institutional `default_timezone` (e.g., `Asia/Jakarta`), while individual `users` and `members` store their personal `timezone` override (falling back to `default_timezone`). Format dates cleanly via `Intl.DateTimeFormat` with explicit timezone labels in both React UI and Handlebars `{{date_format}}`.
  - **ISO Locale & Country Codes:** Enforce **ISO 639-1** for locales (`id`, `en`) and **ISO 3166-1 alpha-2** for country codes (`ID`, `SG`, `US`) across GeoIP, Geocoding, and user profiles.
- **Internationalization (`i18n`) & Theme Translations Management:**
  - **Gettext-Style Handlebars Helpers (`__`, `_n`, `_x`):**
    - `{{__ "Welcome back, {{name}}" name=user.name}}` — primary translation lookup with named variable interpolation.
    - `{{_n "{{count}} alumnus" "{{count}} alumni" count=total}}` — singular/plural translation lookup.
    - `{{_x "Post" "verb"}}` — context-disambiguated translation lookup.
  - **Layered Dictionary Resolution Order:**
    1. Database admin overrides (`translations` table, keyed by `(locale, domain, context, source_key)`).
    2. Active theme locale bundle (`themes/<theme_slug>/locales/<locale>.json` or `.po`).
    3. Core system locale bundle (`locales/<locale>.json`).
    4. Fallback to `default_locale` or raw source key.
  - **Dashboard Translations & Theme String Manager:**
    - Admin UI under **Appearance -> Theme Translations & System i18n** allowing `superadmin`/`editor` to manage locales (`id`, `en`, and custom added locales), click **"Scan Theme Strings"** to extract all `{{__}}` / `{{_n}}` / `{{_x}}` keys directly from `themes/<theme_slug>/**/*.hbs`, edit translations inline (filterable by *All*, *Untranslated*, *Overridden*), and import/export `.json` or `.po` files.
  - **Multi-Language Content Model (`content_translations`):**
    - Polymorphic/relational translation storage (`entity_type`: `article` | `page` | `announcement` | `agenda` | `event`, `entity_id`, `locale`, `title`, `slug`, `excerpt`, `body_html`, `seo_meta`) with unique index on `(entity_type, locale, slug)`, automatic `<html lang="...">`, `hreflang` alternate tags, and localized `og:locale`.
  - **Locale Routing Governance:** Superadmin configures `default_locale`, `enabled_locales`, and `locale_routing_mode` (`prefix_optional` e.g. `/en/articles/...` vs `cookie_header`).
- **Public Frontend Theme Engine (Handlebars `.hbs` + optional HTMX):**
  - Themes live in `themes/<theme_slug>/` (with `theme.json` declaring `text_domain`, `default_locale`, and supported features) with compiled template caching in prod and hot-reload in dev.
  - Dynamic content injection via `{{{landing}}}` (landing page JSON schema), `{{{content_translations}}}` (multi-language article/page/announcement content), and `{{{agenda}}}` / `{{{events}}}` / `{{{certificates}}}` / `{{{support}}}` / `{{{commerce}}}` / `{{{careers}}}` / `{{{campaigns}}}` for toggleable modules.
  - Enforce strict WordPress/Ghost-style **Template Hierarchy & Fallback Resolution**:
    - `singular.hbs` *(Required)*: Base fallback for single post, page, or announcement.
    - `post.hbs` *(Optional)*: Single article/post -> falls back to `singular.hbs`.
    - `page.hbs` *(Optional)*: Single static page -> falls back to `singular.hbs`.
    - `announcement.hbs` *(Optional)*: Single announcement -> falls back to `page.hbs` -> `singular.hbs`.
    - `archive.hbs` *(Required)*: Category, tag, cohort, or post archive listing.
    - `announcements.hbs` *(Optional)*: Announcements listing -> falls back to `archive.hbs`.
    - `search.hbs` *(Required)*: Public search results page.
    - `landing.hbs` *(Required)*: Public landing page (drag-and-drop JSON schema builder).
    - `404.hbs` *(Required)*: Not found page.
    - `404-search.hbs` *(Optional)*: Empty search view -> falls back to `404.hbs`.
    - `maintenance.hbs` *(Required)*: Rendered with HTTP `503` when maintenance mode is active.
    - `error.hbs` *(Required)*: Graceful HTTP `500` error page.
  - Built-in helpers: `{{__}}`, `{{_n}}`, `{{_x}}`, `{{seo_head}}`, `{{asset}}`, `{{date_format}}`, `{{pagination}}`, `{{excerpt}}`, `{{theme_config}}`.
- **Interactive Dashboard & Member Portal (React 19 + Zustand + `BroadcastChannel`):**
  - **React 19** (`hydrateRoot` + `renderToString`) bundled via `Bun.build()` + `bun-plugin-tailwind` (**Tailwind CSS v4**) into static `../../dist/client` files on disk for Nginx (never embedded into the server binary) + `react-icons` (`react-icons/lu`) + native system font stacks (no Google Fonts).
  - **Zustand SSOT + Cross-Tab Sync:** Synced via `BroadcastChannel` named after `Bun.build` `define`-injected `BUILD_ID` (`<version>-<CSPRNG_hex>`) using categorized RPC commands as channel topics (including `locale.switch` and `translation.save` sync across tabs):
    `{ state: "fetch" | "update" | "invalidate" | "error", cmd: "<domain>.<action>", type: "request" | "response" | "event", payload: any }`.
- **Categorized JSON-RPC 2.0 (`/api/rpc`):**
  - All RPC methods MUST follow `<domain>.<action>` naming (e.g., `user.me`, `user.detail`, `member.profile`, `article.list`, `article.save`, `media.list`, `agenda.upcoming`, `event.checkin`, `support.reply`, `invoice.create`, `locale.switch`, `translation.scan`, `translation.save`, `search.global`, `module.toggle`).

---

## 4. Superadmin Governance, Appearance & Security Invariants
- **Dual Identity Boundary (`users` vs `members`):**
  - `users`: Internal staff, admins, editors, and verified alumni accessing `/<custom_panel_slug>` (`alumni_profiles`, dynamic RBAC roles & `resource:action` grants, `preferred_locale`, `timezone`).
  - `members`: Separate external/public accounts (`member_type`: `external`, `preferred_locale`, `timezone`) outside the internal dashboard scope. Users can register as a member (`/portal/register`) via Email/Argon2id or OAuth connectors (`member_connections`) to access `/portal` (event QR tickets, certificates, support tickets, orders/invoices).
  - Account statuses (both tables): `active`, `pending`, `suspended`, `banned`, `archived`, `trash`.
- **Registration & Account Recovery Policy:**
  - Independent toggles for `allow_user_registration` and `allow_member_registration`, plus `default_registration_status` (`pending` or `active`).
  - Toggle `allow_password_reset` supporting **Expiring Single-Use Email Reset Tokens** (`password_resets` with hashed tokens, invalidating active sessions upon reset) AND **WebAuthn Passkey Account Recovery**.
- **Site URL & Host Routing Enforcement:**
  - Configure `site_url` (supporting custom ports) and `host_mode`: `force_redirect` (301/308 redirect non-canonical host/port to `site_url`) vs `allow_any` (mockup/multi-host mode).
  - **Mandatory UI Rule:** Changing `site_url` or enabling `allow_any` MUST display a **Security Risk Warning Confirmation Modal** before saving.
- **Dynamic Custom Panel Base Path:**
  - Default `/dashboard`, runtime-configurable by `superadmin` validated strictly against `/^(?=.{3,32}$)[a-z0-9]+(-[a-z0-9]+)*$/` (blocking reserved system routes like `api`, `oauth`, `portal`, `attachments`, `assets`).
- **Color Scheme Policy (`dark` / `light` / `system`):**
  - Superadmin sets `theme_policy` (`all_enabled` | `dark_only` | `light_only`) and `default_theme` (`dark` | `light` | `system`). Inject an anti-FOUC inline script in SSR HTML.
- **Cryptographic & Network Hardening:**
  - **Argon2id** via `Bun.password`: default `20480` KiB (20MB) memory, parallelism `2`; enforce minimum `8192` KiB (8MB) memory, parallelism `1`.
  - **MFA & OAuth 2.0 Server:** TOTP (`otpauth` + hashed backup codes), WebAuthn Passkeys, Social Connectors (`Google`, `LinkedIn`, `GitHub`, `Microsoft`), and built-in OAuth 2.0 Authorization Server (Auth Code + PKCE & Client Credentials) with a **structured OAuth Login & Consent Screen Customizer** (safe branding/logo/colors/localized scope descriptions only; never unsafe free-form HTML injection).
  - **Rate Limiting & Headers:** Sliding-window/token-bucket rate limiter (Redis/Memcached with in-memory fallback) honoring `CF-Connecting-IP` / `X-Forwarded-For`, strict CSP/CSRF checks, and immutable `audit_logs`.

---

## 5. WordPress-Style Media Library, Chunked Upload & Scoped Image Resize
- **Chunked Upload (`/api/upload/init`, `/api/upload/chunk`, `/api/upload/complete`):** Superadmin-configurable `chunk_size` and `max_file_size`, MIME sniffing, and byte-size integrity checks.
- **Client-Side JS Resizer (`../../src/client/lib/image-resizer.ts`):** `OffscreenCanvas` / `createImageBitmap` pre-resize before chunking (bypassed for certificate templates).
- **Article-Only Server-Side `sharp` (`libvips`) Optimization:**
  - Execute server-side `sharp` resizing **ONLY when upload context is `article`** (never alter certificate templates, raw attachments, or documents).
  - Initialize globally with `sharp.cache(false)` and `sharp.concurrency(1)`. Process strictly via **disk file paths** (`sharp(inputPath, { sequentialRead: true, limitInputPixels: 40_000_000 })`, never `Buffer` in JS heap) inside a bounded queue (max 2 concurrent jobs), calling `.rotate()` to auto-orient and strip EXIF GPS data, outputting WebP variants (`thumb` 320px, `medium` 960px).
- **Storage Layout & Access Control (`/attachments/*`):**
  - Disk path: `storage/uploads/<pub|priv>/YYYY/MM/DD/<media_type>/<uuidv7>.<ext>` where `<media_type>` is strictly `documents`, `images`, or `attachments`.
  - `media` table: `id` (UUIDv7), `name` (original filename), `alt_text`, `path`, `variants`, `media_type`, `upload_context`, `is_pub`, `mime_type`, `size`, `uploader_id`, `created_at` (ISO 8601 UTC).
  - Serving `/attachments/<pub|priv>/YYYY/MM/DD/<media_type>/<uuidv7>.<ext>`:
    - Support `?variant=thumb|medium` for article images.
    - If `is_pub === true` in DB (even if stored under `priv/`), serve directly (`inline`, supporting Nginx `X-Accel-Redirect`).
    - If `is_pub === false`, require valid expiring `?key=<jwt_or_hmac_token>` (`media_id` + `exp`), returning `403 Forbidden` otherwise.
    - If `?download=1`, set `Content-Disposition: attachment; filename="<sanitized_original_name>"` from DB `name`.

---

## 6. Database Portability, Infrastructure Providers & Observability
- **Multi-Database Support:** Portable query adapter & migrations supporting **MySQL/MariaDB**, **PostgreSQL**, and **SQLite** (`bun:sqlite`) with explicit `FOREIGN KEY` constraints (`ON DELETE` policies) and optimal composite/FULLTEXT/cursor-pagination indexes.
- **GeoIP MMDB Provider Manager:** MaxMind-compatible `.mmdb` reader (`maxmind` / `mmdb-lib`) with admin-configurable providers (`direct_url` or `api` with custom auth headers/query params and atomic hot-swap).
- **Geocoding Provider Registry:** Built-in presets (**Nominatim Public** without key with enforced `User-Agent` + 1 req/s throttle, **Nominatim Key/Self-Hosted**, **Google Maps**, **Mapbox**) + **Custom Geocoding Provider** with configurable URL templates, headers, and JSON dot-path parsers (`lat_path`, `lng_path`, `formatted_address_path`, `city_path`, `country_path`).
- **Outbound Email Providers:** Direct SMTP (TLS/STARTTLS, custom auth) + API drivers (**SendGrid**, **Brevo**, **Resend**, **Amazon SES**) with localized email templates and test-send endpoint.
- **System Logs & Observability:** Non-blocking structured logging (`system_error_logs`, `http_access_logs`, `audit_logs`, `mcp_execution_logs`) with ISO 8601 retention rules, GeoIP enrichment, stack trace inspector, and CSV/JSON export.

---

## 7. Core Features, Dynamic MCP Server & Toggleable Modules
- **Core Features (Always On):**
  1. **Articles, Pages & In-Page Quill.js Editor:** Distraction-free in-page editor + floating Quill toolbar + WordPress-style Media Picker Modal (`context: "article"`, never raw base64) + multi-language `content_translations` tabs + **Live `.hbs` Theme Preview** + contribution workflow (`draft` -> `pending_review` -> `published`).
  2. **Theme & Translations Manager:** Activate/inspect `.hbs` themes (`themes/<theme_slug>/`), scan template `{{__}}` / `{{_n}}` / `{{_x}}` strings, edit inline translation overrides in DB, and import/export `.json` / `.po` catalogs.
  3. **Directory & Social Connectors:** Verified alumni (`users`), external members (`members`), custom roles/grants, and social profile badges.
  4. **Email Newsletter System:** Drag-and-drop JSON-to-HTML email builder, segmentation, open/click tracking, and queue dispatch.
  5. **Landing Page Builder:** Drag-and-drop section/block JSON schema builder rendered via active `.hbs` theme / SSR.
  6. **Announcements:** Targeted institutional broadcasts (`announcements.hbs` / `announcement.hbs`).
  7. **Reporting, System Logs & First-Party Analytics:** Privacy-friendly `analytics_daily` aggregation, interactive charts, log reporting, and CSV/XLSX/JSON exports.
- **Dynamic MCP Server (`/api/mcp`):**
  - Streamable HTTP/SSE MCP server secured by built-in OAuth 2.0.
  - **Custom MCP Declarations (`mcp_declarations`):** Superadmin can dynamically register custom Tools, Resources, and Prompts via JSON Schema bound to internal `<domain>.<action>` RPC methods, parameterized read-only SQL templates, or webhooks.
  - **Custom MCP Rules (`mcp_rules`):** Enforce per-tool/per-client RBAC grants, AI rate limits, PII field masking, and human-in-the-loop approval queues.
- **Runtime Toggleable Modules (DB-driven enable/disable without server restart):**
  8. `ai-mcp`: Chrome Built-in AI (**Gemini Nano** / `LanguageModel` API) client assistant + MCP Chat UI.
  9. `forum`: Categories, nested threads, cursor pagination, and SSE live notifications.
  10. `agenda`: Institutional/academic calendar & recurring schedule module (distinct from ticketed events) with IANA timezone conversion, ISO 8601 recurrence durations, monthly/list views, and `.ics` export.
  11. `events`: Public/alumni/member events (with Geocoding venue picker & IANA timezone), HMAC-signed QR tickets (`qrcode` SVG/PNG), browser camera QR scanner (`BarcodeDetector` + `@zxing/browser` fallback), and public verification endpoint.
  12. `certificates`: Drag-and-drop X/Y coordinate JSON canvas editor (`{{participant_name}}`, `{{event_title}}`, `{{cert_no}}`, `{{qr_code}}`) + server PDF generator (`pdf-lib`).
  13. `support`: Helpdesk ticketing for `members` & `users` with `support_categories`, priority/SLA tracking, agent assignment, and optional relational links to `event_id` or `product_id` / `invoice_id`.
  14. `commerce`: Products catalog (`products`), orders (`orders`), sequential itemized invoices (`invoices` + `pdf-lib` PDF export), and payments (`payments`).
  15. `careers`: Alumni job board, business directory, and mentorship matching.
  16. `campaigns`: Scholarship & endowment fundraising drives with donor receipts.

---

## 8. Coding Standard & Style Guide
- **TypeScript & Bun:** Use `bun` for all TypeScript execution, bundling, and testing. Enforce `strict: true`, `noUncheckedIndexedAccess: true`, and `exactOptionalPropertyTypes: true` in `../../tsconfig.json`. Avoid `any` types and ensure all public interfaces are fully typed.
- **Zero-Emoji Policy (Strictly Prohibited):** **NEVER** use Unicode emojis anywhere in the repository—including source code, string literals, UI labels, status badges, error messages, logs, TSDoc/comments, commit messages, seed data, or Markdown documentation. Always use `react-icons` (`react-icons/lu`) or crisp vector SVGs for visual indicators in UI components.
- **Allman Brace Style & Mandatory Block Braces:**
  - Opening braces `{` for all control structures (`if`, `else`, `for`, `while`, `switch`, `try`, `catch`, `finally`), functions, methods, classes, interfaces, and types **MUST** be placed on their own **new line** (Allman style).
  - Always wrap conditional and loop bodies in braces `{ ... }`, even for single-line statements—never write braceless single-line `if (...) return;`.
  - Example:
    ```ts
    if (isAuthorized)
    {
        return grantAccess(user);
    }
    else
    {
        throw new ForbiddenError("Access denied");
    }
    ```
- **Linting & Formatting (`../../biome.json`):** Configure `../../biome.json` (`formatter.bracketSameLine: false`, consistent 4-space indentation, double quotes, semicolons required) and enforce Allman-style brace checks in the lint/test pipeline so K&R formatting is never reintroduced.
- **File Structure & Naming Conventions:** Follow a clear and consistent file structure. Use descriptive names for files and directories, and adhere to established naming conventions for variables, functions, classes, and modules.
- **Documentation:** Maintain comprehensive TSDoc/JSDoc comments for all exported modules, classes, types/interfaces, RPC handlers, middleware, database adapter methods, template resolvers, i18n translators, timezone formatters, and utilities. Include purpose, parameters, return values, and any exceptions thrown.
- **Testing:** Implement a robust testing strategy using `bun test`. Ensure that all core modules and security rules have automated unit and integration tests. Cover various scenarios, including Argon2id policy, session isolation, custom panel slug regex, chunked upload integrity, signed URLs, template fallback resolution, gettext-style helpers, ISO 8601 UTC serialization, categorized RPC, MCP custom rules, QR ticket HMAC verification, and portable SQLite migrations.
- **Code Reviews & Collaboration:** Encourage code reviews and collaboration among team members. Use pull requests for code changes, and ensure that all changes are reviewed and approved before merging into the main branch.
