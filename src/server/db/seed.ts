/** Idempotent install data: system roles with their grants and one row per module. */

import { MODULE_KEYS } from "../../shared/settings";
import { SYSTEM_ROLES } from "../auth/rbac";
import { SettingsStore } from "../settings-store";
import { type Db, newId } from "./index";

/**
 * Inserts missing system roles, grants and module rows. Existing rows (including admin edits to
 * custom roles) are left untouched.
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
}
