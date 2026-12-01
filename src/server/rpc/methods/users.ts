/** `user.me`, `user.detail` and `member.profile`: the caller's own account and panel lookups. */

import { loadRoles } from "../../auth/rbac";
import { fromDbTime } from "../../db";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { str } from "../params";
import { describeAccount } from "./auth";

type P = Record<string, unknown>;

/** Account methods. */
export const usersMethods: RpcRegistry = {
  "user.me": method<P>({
    auth: "users",
    async handler(_p, ctx) {
      return describeAccount(ctx, "users", ctx.session?.ownerId ?? "");
    },
  }),

  "user.detail": method<P>({
    auth: "users",
    grant: "user:read",
    async handler(p, ctx) {
      const id = str(p, "id", 36);
      const [row] = await ctx.db
        .sql`SELECT id, email, username, display_name, status, is_verified_alumni, cohort_year,
        major, company, city, country_code, color_scheme, timezone, preferred_locale, last_seen_at, created_at
        FROM users WHERE id = ${id}`;
      if (!row) {
        throw new RpcError(RPC_ERRORS.notFound, "User not found");
      }
      const account = await describeAccount(ctx, "users", id);
      return {
        ...account,
        status: row.status,
        verifiedAlumni: Number(row.is_verified_alumni) === 1,
        cohortYear: row.cohort_year === null ? null : Number(row.cohort_year),
        major: row.major,
        company: row.company,
        city: row.city,
        countryCode: row.country_code,
        roles: await loadRoles(ctx.db, id),
        lastSeenAt: fromDbTime(row.last_seen_at),
        createdAt: fromDbTime(row.created_at),
      };
    },
  }),

  "member.profile": method<P>({
    auth: "members",
    async handler(_p, ctx) {
      const ownerId = ctx.session?.ownerId ?? "";
      const [row] = await ctx.db.sql`SELECT status, email_verified_at FROM members WHERE id = ${ownerId}`;
      if (!row) {
        throw new RpcError(RPC_ERRORS.notFound, "Member not found");
      }
      return {
        ...(await describeAccount(ctx, "members", ownerId)),
        status: row.status,
        emailVerifiedAt: fromDbTime(row.email_verified_at),
      };
    },
  }),
};
