/** `mcp.*`: MCP declarations, rules and the human-in-the-loop approval queue. */
import { decideApproval, getApproval, listDeclarations, listRules } from "../../mcp/declarations";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { str } from "../params";

type P = Record<string, unknown>;

/** MCP administration methods (superadmin/editor via `mcp:manage`). */
export const mcpMethods: RpcRegistry = {
  "mcp.listDeclarations": method<P>({
    auth: "users",
    grant: "mcp:manage",
    async handler(_p, ctx) {
      return { items: await listDeclarations(ctx.db, false) };
    },
  }),

  "mcp.listRules": method<P>({
    auth: "users",
    grant: "mcp:manage",
    async handler(_p, ctx) {
      return { items: await listRules(ctx.db) };
    },
  }),

  "mcp.approvals": method<P>({
    auth: "users",
    grant: "mcp:manage",
    async handler(_p, ctx) {
      const rows: Record<string, unknown>[] = await ctx.db.sql`
        SELECT * FROM mcp_approvals WHERE status = 'pending' ORDER BY created_at ASC`;
      return {
        items: rows.map((r) => ({
          id: String(r.id),
          declarationId: String(r.declaration_id),
          clientId: String(r.client_id),
          arguments: JSON.parse(String(r.arguments)) as Record<string, unknown>,
          status: String(r.status),
        })),
      };
    },
  }),

  "mcp.approve": method<P>({
    auth: "users",
    grant: "mcp:manage",
    async handler(p, ctx) {
      const ownerId = ctx.session?.ownerId;
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
      }
      const id = str(p, "id", 36);
      const approval = await getApproval(ctx.db, id);
      if (!approval) {
        throw new RpcError(RPC_ERRORS.notFound, "Approval not found");
      }
      if (!(await decideApproval(ctx.db, id, "approved", ownerId))) {
        throw new RpcError(RPC_ERRORS.conflict, "Approval is no longer pending");
      }
      return { ok: true };
    },
  }),

  "mcp.deny": method<P>({
    auth: "users",
    grant: "mcp:manage",
    async handler(p, ctx) {
      const ownerId = ctx.session?.ownerId;
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
      }
      const id = str(p, "id", 36);
      const approval = await getApproval(ctx.db, id);
      if (!approval) {
        throw new RpcError(RPC_ERRORS.notFound, "Approval not found");
      }
      if (!(await decideApproval(ctx.db, id, "denied", ownerId))) {
        throw new RpcError(RPC_ERRORS.conflict, "Approval is no longer pending");
      }
      return { ok: true };
    },
  }),
};
