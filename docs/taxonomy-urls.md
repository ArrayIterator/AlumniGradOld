# WordPress-Style Taxonomy URLs

Listings use WordPress-style taxonomy URLs — no `archive` slug anywhere.
The bases are configurable like WordPress Permalinks (category base + tag
base), defaulting to `category` and `tag`.

## URL mapping

| Old URL (retired) | New URL | Content |
| --- | --- | --- |
| `/archive` | `/category/stories` | Published posts |
| `/archive/stories` | `/category/stories` | Published posts |
| `/archive/careers` | `/category/careers` | Open jobs (careers module must be on) |
| `/archive/<anything-else>` | — (404, was never a route) | — |

| New URL | Content |
| --- | --- |
| `/category/stories` | Published posts (kind listing) |
| `/category/careers` | Open jobs (kind listing, module-gated) |
| `/category/<slug>` | Articles in the `terms` row with `taxonomy = 'category'` and that slug |
| `/tag/<slug>` | Articles in the `terms` row with `taxonomy = 'tag'` and that slug |
| `/category` (bare), `/tag` (bare) | 404 — there is no taxonomy index page |
| `/category/<unknown>`, `/tag/<unknown>` | 404 |

All of the above also work locale-prefixed (`/en/category/stories`,
`/id/tag/alumni`). Announcements, events and agenda keep their standalone
routes (`/announcements`, `/events`, `/agenda`) and are **not** categories:
`/category/announcements` 404s. A built-in kind slug shadows a same-named
category term (`/category/stories` is always the posts listing, even if a
category term with slug `stories` exists).

## How the mapping was decided

The `terms` / `article_terms` tables already exist in migration `0001`
(`taxonomy` is `'category' | 'tag'`, unique on `(taxonomy, slug)`), but no
server code used them — the taxonomy was dormant. The article type
(`post` / `page` / `announcement`) is a *kind*, not a term, so kinds get
built-in category slugs (`stories`, `careers`) while real terms resolve
through the tables. No new tables or migrations were needed. There is still
no panel UI to assign terms to articles (`article.save` does not accept
terms yet) — terms are inserted directly for now; wiring assignment into
`article.save` is the follow-up.

## Redirects

Every retired `/archive/*` URL returns **301** to its new equivalent,
preserving the locale prefix and query string
(`/en/archive/stories?page=2` → `/en/category/stories?page=2`). The one
exception: `/archive/careers` 404s while the careers module is off, exactly
as the listing itself did. No content is served under `/archive/` anymore.
When the bases are customized, the old default bases stop routing (only the
configured base exists) and `/archive/*` redirects to the custom bases.

## Changing the bases (admin)

Settings keys (stored snake_case in the `settings` table):

- `category_base` — default `"category"`
- `tag_base` — default `"tag"`

Change them with the existing settings RPC (superadmin, `settings:update`
grant; no panel Settings form exists yet, so use `setting.update` directly):

```json
{ "jsonrpc": "2.0", "id": 1, "method": "setting.update",
  "params": { "patch": { "categoryBase": "kategori", "tagBase": "label" } } }
```

The change applies on the next request (no restart, no redeploy). Template
links, the sitemap and the `/archive/*` redirects all follow the configured
bases automatically.

### Validation rules

A base must be 2–32 chars, lowercase letters/digits/single hyphens
(`validateTaxonomyBase`, `src/shared/policy.ts`). Reserved and rejected:
every existing first-segment route (`api`, `post`, `page`, `announcements`,
`events`, `agenda`, `search`, `portal`, `login`, …), the retired `archive`
base (kept unambiguous for its redirects), the default panel slug
`dashboard`, and the locale codes `id` / `en` (they would be stripped as
locale prefixes before routing). The two bases must differ from each other
and from the panel slug (`validateTaxonomyBasePair`, checked on the merged
settings in `setting.update`).

### Live-site step (after deploying)

The live database already stores settings rows from before this change, so
defaults do **not** rewrite them:

1. Nothing is required for the new URLs to work — unset `category_base` /
   `tag_base` fall back to the defaults.
2. If the bases are customized, also update the stored `public_navigation`
   (`setting.update` → `publicNavigation`): its `Stories` entry still points
   at `/archive/stories`. That old URL keeps working via the 301, but the
   nav should point at the new URL (or at the custom base — a stored nav
   entry pointing at a replaced default base 404s, because only the
   configured base routes).
3. Do **not** write to the live database directly; use `setting.update`.

## i18n

New user-facing strings `Category` / `Tag` (the archive eyebrow for term
listings) exist in `locales/en.json` + `locales/id.json` and in the theme
bundles (`themes/default/locales/en.json` + `id.json`): `Category` →
`Kategori`, `Tag` → `Tag`.
