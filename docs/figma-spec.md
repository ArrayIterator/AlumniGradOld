# AlumniGrad — Figma-ready screen & component specification (Phase 0)

The clickable mockup in `mockup/` is the reference implementation of this spec. Every frame below maps to a live route (hash router: `#/<route>`); the full index is at `#/screens`.

## 1. Foundations

| Token | Light | Dark | Notes |
| --- | --- | --- | --- |
| `brand/500` | `#3b66f5` | same | focus rings, charts |
| `brand/600` | `#2547ea` | same | primary buttons, active nav |
| `brand/50 · 950` | `#eef4ff` | `#171d53` | active nav background |
| Surface | `white` | `slate-900` | cards, header, sidebar |
| Canvas | `slate-50` | `slate-950` | page background |
| Border | `slate-200` | `slate-800` | 1 px |
| Text / muted | `slate-900` / `slate-500` | `slate-100` / `slate-400` | |
| Status | emerald (success), amber (pending/warn), rose (danger), violet (scheduled), sky (issued/info) | | `StatusBadge` mapping |

- **Typography:** native system stack only (`ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto…`); mono `ui-monospace, SFMono-Regular, Menlo`. Scale: 11 / 12 / 14 / 16 / 20 / 24 / 30 px. No web fonts.
- **Radius:** 6 (badge) · 8 (input/button) · 12 (card) · 16 (modal) · full (avatar, switch).
- **Spacing grid:** 4 px; cards pad 20 px; page gutter 16 px (mobile) / 24 px (≥ md).
- **Elevation:** `shadow-xs` cards, `shadow-2xl` modals/drawers, backdrop `slate-950/50` + 4 px blur.
- **Breakpoints:** sm 640 · md 768 (sidebar appears) · lg 1024 (two-column editors) · xl 1280.
- **Color scheme:** policy `all_enabled | dark_only | light_only`; default `dark | light | system`; resolved pre-paint (anti-FOUC script in `mockup/index.html` and theme `seo_head`). When locked, the scheme toggle renders a "Dark only / Light only" pill.
- **Icons:** `react-icons/lu` (Lucide set), 16–18 px in nav, 14 px in buttons. Social brand icons from `react-icons/fa6`.

## 2. Components (`mockup/src/components/ui.tsx`)

| Component | Variants / props | States |
| --- | --- | --- |
| Button | `primary · secondary · outline · ghost · danger`; `sm 32 · md 36 · lg 44`; optional icon; renders link when `to` set | hover, focus ring, disabled 50 % |
| IconButton | square 36, `aria-label` required | hover |
| Input / Textarea / Select | 36 px height, 8 px radius | focus ring brand/20, disabled, error (rose text under field) |
| Field | label, hint, error | — |
| Switch | 36×20 track; label + description | on/off, disabled |
| Tabs | underline; optional counts; link-based (`to`) or controlled | active, hover |
| Segmented | 2–4 options, `sm/md` | active |
| Card | optional header (title + actions), `padded` | — |
| Badge / StatusBadge | 7 tones | — |
| Table | columns (`header`, `cell`), row click, empty slot | hover row |
| Modal | `sm 448 · md 512 · lg 768 · xl 1152`; header, body, footer | Esc + backdrop close |
| ConfirmModal | `danger` styling for destructive actions | — |
| Drawer | right side, default 448 px | Esc close |
| EmptyState | icon, title, body, action | — |
| PageHeader | title, description, actions | — |
| Stat | label, value, delta (▲ emerald / ▼ rose), icon, hint | — |
| Avatar | initials on hashed hue | — |
| Progress | brand · emerald · amber | — |
| Callout | info · warning · danger · success | — |
| Toaster | bottom-right stack, auto-dismiss 3.5 s | 4 tones |
| LineChart / BarChart | SVG, no chart library | — |
| MockQr | deterministic pseudo-QR from a string | — |
| MediaPicker | xl modal, search + Public/Private filter, single select, inserts attachment path (never base64) | selected ring |
| CommandPalette | `⌘/Ctrl + K`, arrow keys + Enter, groups: Go to · Content · Users · Members · Events · Support | — |

## 3. Frames

### 3.1 Public theme (`themes/default/*.hbs`, rendered in an iframe with a reviewer toolbar)

| Frame | Route | Template (fallback chain) |
| --- | --- | --- |
| Home | `/` | `index` |
| Single post | `/post/:slug` | `post → singular` |
| Single page | `/page/:slug` | `page → singular` |
| Announcements | `/announcements` | `announcements → archive` |
| Announcement detail | `/announcements/:slug` | `announcement → page → singular` |
| Archive | `/archive/:term` | `archive` |
| Search / empty search | `/search?q=` | `search` / `404-search → 404` |
| Landing Page For Page Building | `/:slug` | `landing - following the page builder` |
| 404 · Maintenance (503) · Error (500) | any unknown · `/maintenance` · `/error` | `404` · `maintenance` · `error` |
| Agenda | `/agenda` | `agenda → archive` |
| Events · Event detail | `/events` · `/events/:slug` | `events → archive` · `event → singular` |

Toolbar: template picker, live fallback chain (resolved template highlighted, missing ones struck through), HTTP status, "template present" switch to demo fallback, desktop/mobile (390 px) viewport.

### 3.2 Auth & OAuth (split screen: brand panel left ≥ lg, form right 384 px)

`/login` (password → TOTP step, passkey button) · `/forgot` · `/portal/login` (social + email) · `/portal/register` (respects registration toggle + default status; `?event=` context) · `/portal/forgot` · `/oauth/authorize?client_id=` (scopes list, unverified-client warning, Allow/Deny) · `/verify/:certNo` (public certificate check).

### 3.3 Member portal (`/portal`, top bar + horizontal tab nav, max-width 1152)

Overview (4 stats, upcoming events, recent support) · Events grid → Event registration (alumni-only guard, sold-out/closed states, QR on success) · Ticket wallet (QR modal with signature, `.ics`) · Certificates (verify + signed PDF) · Support list → New ticket modal → Thread (internal notes hidden) · Orders → Invoice document (print/PDF/pay) · Account & security (profile, connected accounts, passkey/2FA).

### 3.4 Internal panel (`/<panel_slug>`, default `/dashboard`; collapsible 240/64 px sidebar grouped Workspace · Content · Community · Operations · Commerce · System; sticky header with breadcrumb, ⌘K search, scheme toggle, notifications, avatar)

| Group | Frames |
| --- | --- |
| Workspace | Overview (KPIs, traffic, cohorts, activity, upcoming events, review queue) · Analytics (metric switch, GeoIP countries, top pages, devices) |
| Content | Articles / Pages / Announcements lists (status tabs, search) · Editor (Quill, media picker, SEO preview, publish/schedule/review, targeting for announcements, preview modal, trash confirm) · Media library (chunked upload progress, detail drawer: alt text, public/private, signed URL, `?download=1`, delete confirm) · Newsletter |
| Community | Users & alumni (filters, invite modal) → User profile (role, MFA, suspend confirm) · External members (status tabs, approve/suspend drawer) · Forum · Careers & mentoring (jobs, mentor match, business directory) |
| Operations | Agenda (list/month, add entry with RRULE, `.ics`) · Events → Event detail (tickets, revoke, settings, geocoded venue) · QR check-in (simulated camera, HMAC verification results incl. forged/revoked/duplicate) · Certificates & digital IDs · Support desk (category SLA cards, status tabs) → Thread (internal notes, assignment, round-robin) |
| Commerce | Commerce (products · orders · invoices tabs, create modals) → Invoice (record payment, void) · Campaigns & giving |
| System | Themes (activate, template coverage) · AI & MCP (declarations drawer with RPC/SQL/webhook validation, rules, OAuth clients, playground) · Logs (system/access/audit/mcp, severity + text filters, JSON drawer) · Modules (toggles hide nav, routes and tools) · Roles & permissions (grant matrix) · Settings (general, appearance, registration, security, uploads, integrations; high-risk modal for Site URL / Allow-any-Host requiring "CONFIRM") |

## 4. Interaction rules

- Every primary button produces a visible result: navigation, modal/drawer, state change, or toast naming the RPC method it maps to.
- Destructive actions always use `ConfirmModal` with a `danger` button.
- Changing the panel slug validates `^(?=.{3,32}$)[a-z0-9]+(-[a-z0-9]+)*$`, blocks reserved routes, and redirects to the new base path after save.
- State persists in `localStorage` and syncs across tabs via `BroadcastChannel` envelopes `{ state, cmd, type, payload }`. `#/screens` → "Reset mock data" restores fixtures.
