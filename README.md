# AlumniGrad
Alumni Grad - System To Connect Alumni & Educational Institution

> **Status: Phase 0 — clickable UI mockup and data design, awaiting approval.** No production backend, database driver or auth cryptography exists yet.

## Phase 0 deliverables

| Deliverable | Location |
| --- | --- |
| Clickable mockup (public theme, `/portal`, `/<panel_slug>`) | `mockup/` — screen index at `#/screens` |
| Public Handlebars theme with fallback hierarchy | `themes/default/` |
| Figma-ready screen & component spec | `docs/figma-spec.md` |
| Mermaid ERD | `docs/database/erd.md` |
| Portable SQL DDL (MySQL/MariaDB, PostgreSQL, SQLite) | `docs/database/schema.sql` |
| Tests (policies, theme hierarchy, invoices, schema on SQLite) | `tests/` |

## Development

Requires [Bun](https://bun.sh) ≥ 1.3.

```sh
bun install
bun run mockup:dev     # build + serve on http://localhost:4173
bun run typecheck
bun run lint
bun test
```
