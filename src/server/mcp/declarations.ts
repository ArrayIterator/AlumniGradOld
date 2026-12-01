/**
 * Dynamic MCP server core (SKILL §7): declarations, rules and tool execution.
 *
 * A declaration binds a named tool / resource / prompt to an internal
 * `<domain>.<action>` RPC method, a parameterized read-only SQL template, or a
 * webhook. Rules (`mcp_rules`) are evaluated in priority order; the first matching
 * rule decides the outcome: `deny`, `require_grant`, `rate_limit`, `require_approval`
 * or `mask` (PII fields are redacted from the result). Rules that do not match fall
 * through to `allow`. Rule matching is a small expression language:
 * `tool:<name>`, `client:<client_id>`, `scope:<scope>` and `*`, joined with `&`.
 */
import { isReadOnlySelect } from "../../shared/policy";
import { introspectAccessToken } from "../auth/oauth";
import type { Db } from "../db";
import { newId, toDbTime } from "../db";
import type { RateLimiter } from "../security/rate-limit";

/** Declaration kinds. */
export type McpKind = "tool" | "resource" | "prompt";
/** Declaration binding kinds. */
export type McpBinding = "rpc" | "sql" | "webhook";

/** One `mcp_declarations` row. */
export interface McpDeclaration {
  id: string;
  kind: McpKind;
  name: string;
  description: string;
  binding: McpBinding;
  bindingTarget: string;
  inputSchema: Record<string, unknown> | null;
  requiredGrant: string | null;
  isEnabled: boolean;
}

/** One `mcp_rules` row. */
export interface McpRule {
  id: string;
  name: string;
  matchExpression: string;
  effect: "allow" | "deny" | "mask" | "rate_limit" | "require_approval" | "require_grant";
  config: Record<string, unknown> | null;
  priority: number;
  isEnabled: boolean;
}

/** Loads every enabled declaration, ordered by name. */
export async function listDeclarations(db: Db, enabledOnly = true): Promise<McpDeclaration[]> {
  const rows: Record<string, unknown>[] = enabledOnly
    ? await db.sql`SELECT * FROM mcp_declarations WHERE is_enabled = 1 ORDER BY name`
    : await db.sql`SELECT * FROM mcp_declarations ORDER BY name`;
  return rows.map((r) => ({
    id: String(r.id),
    kind: r.kind as McpKind,
    name: String(r.name),
    description: String(r.description),
    binding: r.binding as McpBinding,
    bindingTarget: String(r.binding_target),
    inputSchema: r.input_schema ? (JSON.parse(String(r.input_schema)) as Record<string, unknown>) : null,
    requiredGrant: (r.required_grant as string | null) ?? null,
    isEnabled: Number(r.is_enabled) === 1,
  }));
}

/** Loads every enabled rule, lowest priority number first. */
export async function listRules(db: Db): Promise<McpRule[]> {
  const rows: Record<string, unknown>[] = await db.sql`
    SELECT * FROM mcp_rules WHERE is_enabled = 1 ORDER BY priority ASC, name ASC`;
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    matchExpression: String(r.match_expression),
    effect: r.effect as McpRule["effect"],
    config: r.config ? (JSON.parse(String(r.config)) as Record<string, unknown>) : null,
    priority: Number(r.priority),
    isEnabled: Number(r.is_enabled) === 1,
  }));
}

/** Context a rule is matched against. */
export interface RuleContext {
  tool: string;
  clientId: string;
  scope: string | null;
  grants: ReadonlySet<string>;
}

/** True when one `key:value` term matches the context (`*` matches everything). */
export function matchTerm(term: string, ctx: RuleContext): boolean {
  if (term === "*") {
    return true;
  }
  const [key, ...rest] = term.split(":");
  const value = rest.join(":");
  if (value === "*") {
    return true;
  }
  if (key === "tool") {
    return ctx.tool === value;
  }
  if (key === "client") {
    return ctx.clientId === value;
  }
  if (key === "scope") {
    return ctx.scope === value;
  }
  return false;
}

/** True when every `&`-joined term of the expression matches. */
export function matchExpression(expression: string, ctx: RuleContext): boolean {
  return expression
    .split("&")
    .map((t) => t.trim())
    .filter(Boolean)
    .every((term) => matchTerm(term, ctx));
}

/** Outcome of rule evaluation. */
export type RuleOutcome =
  | { decision: "allow" }
  | { decision: "deny"; rule: string }
  | { decision: "require_grant"; rule: string; grant: string }
  | { decision: "rate_limit"; rule: string; limit: number; windowMs: number }
  | { decision: "require_approval"; rule: string }
  | { decision: "mask"; rule: string; fields: string[] };

/**
 * Evaluates the rules for one tool call, in priority order.
 * @returns the first decisive outcome; `allow` when nothing matches or only `mask`
 *   rules matched (masking is collected and applied to the result afterwards).
 */
export function evaluateRules(
  rules: McpRule[],
  ctx: RuleContext,
): { outcome: RuleOutcome; maskFields: string[] } {
  const maskFields: string[] = [];
  for (const rule of rules) {
    if (!matchExpression(rule.matchExpression, ctx)) {
      continue;
    }
    const config = rule.config ?? {};
    if (rule.effect === "deny") {
      return { outcome: { decision: "deny", rule: rule.name }, maskFields };
    }
    if (rule.effect === "require_grant") {
      const grant = typeof config.grant === "string" ? config.grant : "";
      if (grant && !ctx.grants.has(grant) && !ctx.grants.has("*")) {
        return { outcome: { decision: "require_grant", rule: rule.name, grant }, maskFields };
      }
      continue;
    }
    if (rule.effect === "rate_limit") {
      const limit = typeof config.limit === "number" ? config.limit : 60;
      const windowMs = typeof config.windowMs === "number" ? config.windowMs : 60_000;
      return { outcome: { decision: "rate_limit", rule: rule.name, limit, windowMs }, maskFields };
    }
    if (rule.effect === "require_approval") {
      return { outcome: { decision: "require_approval", rule: rule.name }, maskFields };
    }
    if (rule.effect === "mask") {
      const fields = Array.isArray(config.fields) ? (config.fields as string[]) : [];
      maskFields.push(...fields);
    }
  }
  if (maskFields.length) {
    return { outcome: { decision: "mask", rule: "mask", fields: maskFields }, maskFields };
  }
  return { outcome: { decision: "allow" }, maskFields };
}

/** Keys that are always treated as PII and masked when a `mask` rule applies. */
export const DEFAULT_MASK_FIELDS = ["email", "phone", "password", "token", "secret", "ssn", "address"];

/** Deep-copies a value with the listed fields (plus the default PII keys) redacted. */
export function maskPii(value: unknown, fields: string[] = []): unknown {
  const wanted = new Set([...DEFAULT_MASK_FIELDS, ...fields].map((f) => f.toLowerCase()));
  const redact = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      return v.map(redact);
    }
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, val]) => [
          k,
          wanted.has(k.toLowerCase()) ? "[masked]" : redact(val),
        ]),
      );
    }
    return v;
  };
  return redact(value);
}

/** A pending human-in-the-loop approval. */
export interface McpApproval {
  id: string;
  declarationId: string;
  clientId: string;
  arguments: Record<string, unknown>;
  status: "pending" | "approved" | "denied" | "expired";
}

/** Creates a pending approval for a tool call that a rule flagged. */
export async function requestApproval(
  db: Db,
  declarationId: string,
  clientId: string,
  args: Record<string, unknown>,
): Promise<string> {
  const id = newId();
  await db.sql`INSERT INTO mcp_approvals (id, declaration_id, client_id, arguments, status)
    VALUES (${id}, ${declarationId}, ${clientId}, ${JSON.stringify(args)}, 'pending')`;
  return id;
}

/** Decides a pending approval (superadmin only, via RPC). */
export async function decideApproval(
  db: Db,
  id: string,
  status: "approved" | "denied",
  decidedBy: string,
): Promise<boolean> {
  const updated = await db.sql`UPDATE mcp_approvals SET status = ${status}, decided_by = ${decidedBy},
    decided_at = ${toDbTime(new Date())} WHERE id = ${id} AND status = 'pending'`;
  return updated.count > 0;
}

/** Loads a pending approval. */
export async function getApproval(db: Db, id: string): Promise<McpApproval | null> {
  const rows: Record<string, unknown>[] = await db.sql`SELECT * FROM mcp_approvals WHERE id = ${id}`;
  const r = rows[0];
  if (!r) {
    return null;
  }
  return {
    id: String(r.id),
    declarationId: String(r.declaration_id),
    clientId: String(r.client_id),
    arguments: JSON.parse(String(r.arguments)) as Record<string, unknown>,
    status: r.status as McpApproval["status"],
  };
}

/** Result of executing a tool. */
export type McpExecuteResult =
  | { ok: true; result: unknown; approvalId?: string }
  | { ok: false; error: string; approvalId?: string };

/** Callbacks the executor needs from the app (RPC dispatch and the rate limiter). */
export interface McpExecutorDeps {
  db: Db;
  limiter: RateLimiter;
  /** Dispatches an internal `<domain>.<action>` RPC method with the given params. */
  dispatchRpc: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  /** Performs a webhook call (defaults to `fetch`). */
  fetchWebhook?: (url: string, body: unknown) => Promise<unknown>;
}

/**
 * Executes one tool call end to end: authentication (OAuth Bearer), declaration
 * lookup, rule evaluation (deny / grant / rate limit / approval / mask), binding
 * execution (RPC, read-only SQL or webhook) and PII masking.
 * @param bearer - raw Bearer access token, or `null` for anonymous calls (rejected).
 */
export async function executeTool(
  deps: McpExecutorDeps,
  bearer: string | null,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpExecuteResult> {
  if (!bearer) {
    return { ok: false, error: "Authentication required: Bearer token missing." };
  }
  const token = await introspectAccessToken(deps.db, bearer);
  if (!token) {
    return { ok: false, error: "Invalid or expired access token." };
  }
  if (!token.scopes.includes("mcp")) {
    return { ok: false, error: "Token lacks the mcp scope." };
  }
  const declarations = await listDeclarations(deps.db);
  const declaration = declarations.find((d) => d.kind === "tool" && d.name === toolName);
  if (!declaration) {
    return { ok: false, error: `Unknown tool: ${toolName}.` };
  }
  const ctx: RuleContext = {
    tool: toolName,
    clientId: token.clientId,
    scope: token.scope,
    grants: new Set<string>(),
  };
  const rules = await listRules(deps.db);
  const { outcome, maskFields } = evaluateRules(rules, ctx);
  if (outcome.decision === "deny") {
    return { ok: false, error: `Denied by rule ${outcome.rule}.` };
  }
  if (outcome.decision === "require_grant") {
    return { ok: false, error: `Rule ${outcome.rule} requires grant ${outcome.grant}.` };
  }
  if (outcome.decision === "rate_limit") {
    const decision = deps.limiter.hit(`mcp:${token.clientId}:${toolName}`, outcome.limit, outcome.windowMs);
    if (!decision.allowed) {
      return {
        ok: false,
        error: `AI rate limit exceeded for ${toolName}; retry in ${decision.retryAfter}s.`,
      };
    }
  }
  if (outcome.decision === "require_approval") {
    const approvalId = await requestApproval(deps.db, declaration.id, token.clientId, args);
    return { ok: false, error: "This call requires human approval.", approvalId };
  }
  let result: unknown;
  try {
    if (declaration.binding === "rpc") {
      result = await deps.dispatchRpc(declaration.bindingTarget, args);
    } else if (declaration.binding === "sql") {
      if (!isReadOnlySelect(declaration.bindingTarget)) {
        return { ok: false, error: "SQL binding must be a read-only SELECT." };
      }
      // SQL templates bind arguments positionally as `$1, $2, …` in argument order;
      // values are always bound parameters, never interpolated into the SQL text.
      const rows = await deps.db.sql.unsafe(declaration.bindingTarget, Object.values(args));
      result = rows;
    } else {
      const fetchWebhook =
        deps.fetchWebhook ??
        (async (url: string, body: unknown) => {
          const res = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          if (!res.ok) {
            throw new Error(`Webhook failed: ${res.status}`);
          }
          return res.json();
        });
      result = await fetchWebhook(declaration.bindingTarget, { tool: toolName, arguments: args });
    }
  } catch (error) {
    return { ok: false, error: `Tool execution failed: ${String(error)}` };
  }
  if (maskFields.length) {
    result = maskPii(result, maskFields);
  }
  return { ok: true, result };
}
