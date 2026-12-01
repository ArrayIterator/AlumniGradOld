/** Panel administration: `user.*`, `member.*`, `setting.*`, `module.*` and `audit.*`. */
import {
  MODULE_KEYS,
  type SettingsRisk,
  settingsRisks,
  validateSettingsPatch,
  validateTaxonomyBasePair,
} from "../../../shared/settings";
import { ACCOUNT_STATUSES, createUser } from "../../accounts";
import { audit, listAudit } from "../../audit";
import { loadRoles } from "../../auth/rbac";
import { revokeAllSessions } from "../../auth/sessions";
import { fromDbTime, likeEscape, toDbTime, toNumber } from "../../db";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { bool, email, oneOf, optStr, paging, str } from "../params";

type P = Record<string, unknown>;

/** Administrative methods. */
export const adminMethods: RpcRegistry = {
  "user.list": method<P>({
    auth: "users",
    grant: "user:read",
    async handler(p, ctx) {
      const { limit, offset } = paging(p);
      const term = optStr(p, "search", 120);
      const pattern = term ? `%${likeEscape(term.toLowerCase())}%` : null;
      const where = pattern
        ? ctx.db
            .sql`WHERE LOWER(email) LIKE ${pattern} ESCAPE '!' OR LOWER(display_name) LIKE ${pattern} ESCAPE '!' OR LOWER(username) LIKE ${pattern} ESCAPE '!'`
        : ctx.db.sql``;
      const rows = await ctx.db
        .sql`SELECT id, email, username, display_name, status, is_verified_alumni, cohort_year, last_seen_at, created_at
        FROM users ${where} ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`;
      const [count] = await ctx.db.sql`SELECT COUNT(*) AS n FROM users ${where}`;
      // Roles in one query for the whole page (not one per row): the IN list is
      // bound as an array parameter, which Bun.SQL expands portably.
      const ids = (rows as Record<string, unknown>[]).map((r) => String(r.id));
      const rolesByUser = new Map<string, string[]>();
      if (ids.length > 0) {
        const roleRows: { user_id: string; slug: string }[] = await ctx.db
          .sql`SELECT ur.user_id, r.slug FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id IN ${ctx.db.sql(ids)} ORDER BY r.slug`;
        for (const row of roleRows) {
          const list = rolesByUser.get(row.user_id) ?? [];
          list.push(row.slug);
          rolesByUser.set(row.user_id, list);
        }
      }
      const items = (rows as Record<string, unknown>[]).map((r) => ({
        id: r.id,
        email: r.email,
        username: r.username,
        displayName: r.display_name,
        status: r.status,
        verifiedAlumni: Number(r.is_verified_alumni) === 1,
        cohortYear: r.cohort_year === null ? null : Number(r.cohort_year),
        roles: rolesByUser.get(String(r.id)) ?? [],
        lastSeenAt: fromDbTime(r.last_seen_at),
        createdAt: fromDbTime(r.created_at),
      }));
      return { items, total: toNumber(count?.n) };
    },
  }),

  "user.create": method<P>({
    auth: "users",
    grant: "user:create",
    async handler(p, ctx) {
      const roles = Array.isArray(p.roles) ? p.roles.map((r) => String(r).trim().toLowerCase()) : ["user"];
      if (roles.some((r) => !/^[a-z0-9-]{1,64}$/.test(r))) {
        throw new RpcError(RPC_ERRORS.invalidParams, "Invalid params: roles", { field: "roles" });
      }
      if (roles.includes("superadmin") && !ctx.grants.has("*")) {
        throw new RpcError(RPC_ERRORS.forbidden, "Only a superadmin can grant superadmin");
      }
      const input = {
        email: email(p),
        username: str(p, "username", 64, 3).toLowerCase(),
        displayName: str(p, "displayName", 160),
        password: typeof p.password === "string" ? p.password : "",
        status: oneOf(p, "status", ACCOUNT_STATUSES, "active"),
        roles,
      };
      const id = await createUser(ctx.db, input, ctx.site);
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "user.create",
        resourceType: "user",
        resourceId: id,
        after: { ...input, password: undefined },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return { id };
    },
  }),

  "user.setStatus": method<P>({
    auth: "users",
    grant: "user:update",
    async handler(p, ctx) {
      const id = str(p, "id", 36);
      const status = oneOf(p, "status", ACCOUNT_STATUSES);
      if (id === ctx.session?.ownerId && status !== "active") {
        throw new RpcError(RPC_ERRORS.conflict, "You cannot deactivate your own account");
      }
      const [before] = await ctx.db.sql`SELECT status FROM users WHERE id = ${id}`;
      if (!before) {
        throw new RpcError(RPC_ERRORS.notFound, "User not found");
      }
      if ((await loadRoles(ctx.db, id)).includes("superadmin") && !ctx.grants.has("*")) {
        throw new RpcError(RPC_ERRORS.forbidden, "Only a superadmin can change a superadmin");
      }
      await ctx.db
        .sql`UPDATE users SET status = ${status}, updated_at = ${toDbTime(new Date())} WHERE id = ${id}`;
      if (status !== "active") {
        await revokeAllSessions(ctx.db, "users", id);
      }
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "user.setStatus",
        resourceType: "user",
        resourceId: id,
        before: { status: before.status },
        after: { status },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return { id, status };
    },
  }),

  "member.list": method<P>({
    auth: "users",
    grant: "member:read",
    async handler(p, ctx) {
      const { limit, offset } = paging(p);
      const rows = await ctx.db
        .sql`SELECT id, email, display_name, organization, status, created_at FROM members
        ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`;
      const [count] = await ctx.db.sql`SELECT COUNT(*) AS n FROM members`;
      return {
        items: (rows as Record<string, unknown>[]).map((r) => ({
          id: r.id,
          email: r.email,
          displayName: r.display_name,
          organization: r.organization,
          status: r.status,
          createdAt: fromDbTime(r.created_at),
        })),
        total: toNumber(count?.n),
      };
    },
  }),

  "member.setStatus": method<P>({
    auth: "users",
    grant: "member:suspend",
    async handler(p, ctx) {
      const id = str(p, "id", 36);
      const status = oneOf(p, "status", ACCOUNT_STATUSES);
      const [before] = await ctx.db.sql`SELECT status FROM members WHERE id = ${id}`;
      if (!before) {
        throw new RpcError(RPC_ERRORS.notFound, "Member not found");
      }
      await ctx.db
        .sql`UPDATE members SET status = ${status}, updated_at = ${toDbTime(new Date())} WHERE id = ${id}`;
      if (status !== "active") {
        await revokeAllSessions(ctx.db, "members", id);
      }
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "member.setStatus",
        resourceType: "member",
        resourceId: id,
        before: { status: before.status },
        after: { status },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return { id, status };
    },
  }),

  "setting.get": method<P>({
    auth: "users",
    grant: "settings:read",
    handler: async (_p, ctx) => ctx.settings.get(),
  }),

  "setting.update": method<P>({
    auth: "users",
    grant: "settings:update",
    async handler(p, ctx) {
      const { patch, errors } = validateSettingsPatch(p.patch);
      if (Object.keys(errors).length) {
        throw new RpcError(RPC_ERRORS.invalidParams, "Invalid settings", { errors });
      }
      const before = await ctx.settings.get();
      // Cross-field check the patch validator cannot see on its own: the two
      // taxonomy bases must differ from each other and from the panel slug
      // after the patch is applied, whichever field(s) it changes.
      const merged = { ...before, ...patch };
      const pairError = validateTaxonomyBasePair(merged.categoryBase, merged.tagBase, merged.panelSlug);
      if (pairError) {
        throw new RpcError(RPC_ERRORS.invalidParams, "Invalid settings", {
          errors: {
            [patch.categoryBase !== undefined ? "categoryBase" : "tagBase"]: pairError,
          },
        });
      }
      const risks = settingsRisks(before, patch);
      const confirmed = new Set(Array.isArray(p.confirm) ? (p.confirm as SettingsRisk[]) : []);
      const missing = risks.filter((r) => !confirmed.has(r));
      if (missing.length) {
        throw new RpcError(RPC_ERRORS.confirmationRequired, "High-risk change needs confirmation", {
          risks: missing,
        });
      }
      const after = await ctx.settings.update(patch, ctx.session?.ownerId ?? null);
      const changed = Object.keys(patch) as (keyof typeof patch)[];
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "setting.update",
        resourceType: "settings",
        before: Object.fromEntries(changed.map((k) => [k, before[k]])),
        after: patch,
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return after;
    },
  }),

  "module.list": method<P>({
    auth: "users",
    handler: async (_p, ctx) => ctx.settings.modules(),
  }),

  "module.toggle": method<P>({
    auth: "users",
    grant: "module:toggle",
    async handler(p, ctx) {
      const key = oneOf(p, "key", MODULE_KEYS);
      const enabled = bool(p, "enabled");
      const before = (await ctx.settings.modules())[key];
      await ctx.settings.setModule(key, enabled);
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "module.toggle",
        resourceType: "module",
        resourceId: key,
        before: { enabled: before },
        after: { enabled },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return ctx.settings.modules();
    },
  }),

  "audit.list": method<P>({
    auth: "users",
    grant: "log:read",
    async handler(p, ctx) {
      const { limit, offset } = paging(p);
      return listAudit(ctx.db, { resourceType: optStr(p, "resourceType", 48) ?? undefined, limit, offset });
    },
  }),
};
