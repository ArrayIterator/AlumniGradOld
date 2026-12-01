/**
 * Role-based access control for internal `users`. Grants are `resource:action` strings;
 * `resource:*` and `*` act as wildcards. Members never receive grants.
 */
import type { Db } from "../db";

/** Actions available per resource. */
export const RESOURCE_ACTIONS: Record<string, readonly string[]> = {
  article: ["read", "create", "update", "publish", "delete"],
  media: ["read", "upload", "delete"],
  user: ["read", "create", "update", "delete"],
  member: ["read", "update", "suspend"],
  event: ["read", "create", "update", "checkin"],
  agenda: ["read", "create", "update"],
  forum: ["read", "create", "moderate"],
  certificate: ["read", "create"],
  product: ["read", "create"],
  order: ["read", "create"],
  payment: ["create"],
  job: ["read", "create"],
  business: ["read"],
  mentorship: ["read", "create"],
  campaign: ["read", "create"],
  donation: ["read", "create"],
  newsletter: ["read", "create", "send"],
  landing: ["read", "update"],
  analytics: ["read", "export"],
  support: ["read", "reply", "assign"],
  invoice: ["read", "create", "void"],
  settings: ["read", "update"],
  /** Translations management (`Localization > Translations`); separate from settings so editors can translate without changing site settings. */
  translation: ["read", "update"],
  module: ["toggle"],
  log: ["read", "export"],
  mcp: ["manage", "execute"],
};

const all = (filter: (resource: string) => boolean = () => true) =>
  Object.entries(RESOURCE_ACTIONS)
    .filter(([r]) => filter(r))
    .flatMap(([r, actions]) => actions.map((a) => `${r}:${a}`));

/** Built-in roles seeded on install (`roles.is_system = 1`). */
export const SYSTEM_ROLES: Record<string, { name: string; grants: readonly string[] }> = {
  superadmin: { name: "Superadmin", grants: ["*"] },
  admin: {
    name: "Administrator",
    grants: [...all((r) => r !== "settings" && r !== "module"), "settings:read"],
  },
  editor: {
    name: "Editor",
    grants: [
      "article:read",
      "article:create",
      "article:update",
      "article:publish",
      "media:read",
      "media:upload",
      "event:read",
      "agenda:read",
      "agenda:create",
      "agenda:update",
      "translation:read",
      "translation:update",
    ],
  },
  author: {
    name: "Author",
    grants: ["article:read", "article:create", "article:update", "media:read", "media:upload"],
  },
  contributor: { name: "Contributor", grants: ["article:read", "article:create", "media:read"] },
  user: { name: "User", grants: ["article:read", "event:read", "agenda:read"] },
};

/**
 * Checks a grant against a grant set, honoring `*` and `resource:*` wildcards.
 * @param required - `resource:action`.
 */
export function hasGrant(grants: ReadonlySet<string>, required: string): boolean {
  if (grants.has("*") || grants.has(required)) {
    return true;
  }
  const resource = required.split(":")[0];
  return grants.has(`${resource}:*`);
}

/** Loads the union of grants from every role assigned to a user. */
export async function loadGrants(db: Db, userId: string): Promise<Set<string>> {
  const rows: { grant_key: string }[] = await db.sql`
    SELECT DISTINCT rg.grant_key FROM user_roles ur
    JOIN role_grants rg ON rg.role_id = ur.role_id
    WHERE ur.user_id = ${userId}`;
  return new Set(rows.map((r) => r.grant_key));
}

/** Lists role slugs assigned to a user. */
export async function loadRoles(db: Db, userId: string): Promise<string[]> {
  const rows: { slug: string }[] = await db.sql`
    SELECT r.slug FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ${userId} ORDER BY r.slug`;
  return rows.map((r) => r.slug);
}
