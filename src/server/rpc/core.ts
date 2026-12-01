/**
 * JSON-RPC 2.0 over `POST /api/rpc`. Methods are namespaced (`article.save`) and declare which
 * identity scope they accept, the RBAC grant they need and the module they belong to; the
 * dispatcher enforces all three plus CSRF before a handler runs.
 */
import { isRpcMethod } from "../../shared/policy";
import type { ModuleKey, Settings } from "../../shared/settings";
import { resolveSiteForRequest } from "../../shared/settings";
import { hasGrant, loadGrants } from "../auth/rbac";
import { findSession, SESSION_COOKIE, type Session, type SessionScope, safeEqual } from "../auth/sessions";
import type { Config } from "../config";
import type { Db } from "../db";
import type { RateLimiter } from "../security/rate-limit";
import type { SettingsStore } from "../settings-store";

/** Standard and application error codes. */
export const RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  unauthenticated: -32001,
  forbidden: -32003,
  moduleDisabled: -32004,
  notFound: -32005,
  conflict: -32009,
  rateLimited: -32029,
  confirmationRequired: -32010,
} as const;

/** Error thrown by handlers to produce a JSON-RPC error object. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/** Services shared by every request. */
export interface AppServices {
  db: Db;
  config: Config;
  settings: SettingsStore;
  limiter: RateLimiter;
}

/** Per-call context handed to handlers. */
export interface RpcContext extends AppServices {
  req: Request;
  ip: string | null;
  correlationId: string;
  site: Settings;
  /** Session of the scope the method requires (`null` for public methods). */
  session: Session | null;
  /** Grants of the calling user (empty for members and anonymous callers). */
  grants: ReadonlySet<string>;
  /** `Set-Cookie` values to attach to the HTTP response. */
  cookies: string[];
}

/** Which callers may invoke a method. */
export type RpcAuth = "public" | SessionScope | "any";

/**
 * `"any"` accepts exactly one identity: a `users` session or a `members`
 * session, never both at once. When both cookies are present the first scope
 * whose session exists *and* whose CSRF token matches wins (users first);
 * the ticket/record owner is always the winning session alone, so the two
 * identity tables stay isolated exactly as with single-scope methods.
 * Grants are users-only: a `grant` on an `"any"` method is enforced for
 * users callers and can never be satisfied by a member.
 */

/** A registered RPC method. */
export interface RpcMethod<P = Record<string, unknown>> {
  auth: RpcAuth;
  /** Required `resource:action` grant (users scope only). */
  grant?: string;
  /** Method is unavailable while this module is disabled. */
  module?: ModuleKey;
  handler(params: P, ctx: RpcContext): Promise<unknown>;
}

/** Method table keyed by namespaced name. */
export type RpcRegistry = Record<string, RpcMethod<never>>;

/** Defines a method with typed params. */
export const method = <P>(def: RpcMethod<P>): RpcMethod<never> => def as unknown as RpcMethod<never>;

type Id = string | number | null;
type RpcResponse = {
  jsonrpc: "2.0";
  id: Id;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

const failure = (id: Id, code: number, message: string, data?: unknown): RpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: data === undefined ? { code, message } : { code, message, data },
});

/** Maximum calls per batch. */
export const MAX_BATCH = 20;

/** Base context for a request, before scope resolution. */
export type RequestContext = Omit<RpcContext, "session" | "grants">;

async function invoke(
  registry: RpcRegistry,
  call: unknown,
  base: RequestContext,
): Promise<RpcResponse | null> {
  if (!call || typeof call !== "object" || Array.isArray(call)) {
    return failure(null, RPC_ERRORS.invalidRequest, "Invalid request");
  }
  const { jsonrpc, method: name, params = {}, id } = call as Record<string, unknown>;
  const isNotification = !("id" in (call as object));
  const replyId: Id = typeof id === "string" || typeof id === "number" ? id : null;
  const reply = (r: RpcResponse) => (isNotification ? null : r);
  if (
    jsonrpc !== "2.0" ||
    typeof name !== "string" ||
    (id !== undefined && replyId === null && id !== null)
  ) {
    return failure(replyId, RPC_ERRORS.invalidRequest, "Invalid request");
  }
  const def = isRpcMethod(name) && Object.hasOwn(registry, name) ? registry[name] : undefined;
  if (!def) {
    return reply(failure(replyId, RPC_ERRORS.methodNotFound, `Method not found: ${name}`));
  }
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return reply(failure(replyId, RPC_ERRORS.invalidParams, "Params must be an object"));
  }
  try {
    const ctx = await authorize(def, base);
    const result = await def.handler(params as never, ctx);
    return reply({ jsonrpc: "2.0", id: replyId, result: result ?? null });
  } catch (error) {
    if (error instanceof RpcError) {
      return reply(failure(replyId, error.code, error.message, error.data));
    }
    console.error(
      JSON.stringify({
        level: "error",
        correlationId: base.correlationId,
        method: name,
        error: String(error),
      }),
    );
    return reply(
      failure(replyId, RPC_ERRORS.internal, "Internal error", { correlationId: base.correlationId }),
    );
  }
}

/** Reads a cookie value by name. */
export function readCookie(req: Request, name: string): string | undefined {
  for (const part of req.headers.get("cookie")?.split(";") ?? []) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      return decodeURIComponent(rest.join("="));
    }
  }
  return undefined;
}

async function authorize(def: RpcMethod<never>, base: RequestContext): Promise<RpcContext> {
  // Resolve the site for this request before any handler runs: a handler must
  // never see an empty `siteUrl` — an unconfigured site is global, so the
  // origin is derived from the request. Idempotent when the site is already
  // configured, and it also covers callers that dispatch directly (tests,
  // MCP) instead of going through the HTTP pipeline.
  const site = resolveSiteForRequest(base.site, base.req, base.config.trustProxy);
  base = { ...base, site };
  if (def.module && !(await base.settings.modules())[def.module]) {
    throw new RpcError(RPC_ERRORS.moduleDisabled, `Module disabled: ${def.module}`);
  }
  if (def.auth === "public") {
    return { ...base, session: null, grants: new Set() };
  }
  const csrf = base.req.headers.get("x-csrf-token") ?? "";
  const scopes: SessionScope[] = def.auth === "any" ? ["users", "members"] : [def.auth];
  let sawSession = false;
  for (const scope of scopes) {
    const session = await findSession(base.db, scope, readCookie(base.req, SESSION_COOKIE[scope]));
    if (!session) {
      continue;
    }
    sawSession = true;
    if (!safeEqual(csrf, session.csrfToken)) {
      continue;
    }
    const grants = scope === "users" ? await loadGrants(base.db, session.ownerId) : new Set<string>();
    if (def.grant && !hasGrant(grants, def.grant)) {
      throw new RpcError(RPC_ERRORS.forbidden, `Missing grant: ${def.grant}`);
    }
    return { ...base, session, grants };
  }
  // A session existed but its CSRF token did not match: same failure as the
  // single-scope path (forbidden, not unauthenticated), so a stolen cookie
  // without the token is never mistaken for "not logged in".
  if (sawSession) {
    throw new RpcError(RPC_ERRORS.forbidden, "Invalid CSRF token");
  }
  throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
}

/**
 * Executes a parsed JSON-RPC payload (single call or batch).
 * @returns the response body, or `null` when every call was a notification.
 */
export async function dispatch(
  registry: RpcRegistry,
  payload: unknown,
  base: RequestContext,
): Promise<unknown> {
  if (Array.isArray(payload)) {
    if (payload.length === 0 || payload.length > MAX_BATCH) {
      return failure(null, RPC_ERRORS.invalidRequest, `Batch must contain 1-${MAX_BATCH} calls`);
    }
    const results: RpcResponse[] = [];
    for (const call of payload) {
      const result = await invoke(registry, call, base);
      if (result) {
        results.push(result);
      }
    }
    return results.length ? results : null;
  }
  return invoke(registry, payload, base);
}

/** Parse-error response for unreadable bodies. */
export const parseError = () => failure(null, RPC_ERRORS.parse, "Parse error");
