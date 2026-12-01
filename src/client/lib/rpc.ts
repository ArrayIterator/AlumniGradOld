/**
 * JSON-RPC 2.0 client for the production panel and portal (`POST /api/rpc`).
 *
 * The server only accepts categorized methods (`<domain>.<action>`, see
 * {@link isRpcMethod}); this module enforces the same rule on the client so a
 * typo can never reach the wire. Authenticated calls send the session CSRF
 * token as `x-csrf-token` — the server rejects state-changing calls without
 * it, and the token itself is never stored in `localStorage`.
 */
import { isRpcMethod } from "../../shared/policy";

/** Identity scope: internal staff/alumni (`users`) or external members (`members`). */
export type SessionScope = "users" | "members";

/** Account returned by `auth.login` / `auth.session`. */
export interface SessionAccount {
  /** Owner id (UUIDv7). */
  id: string;
  /** Account scope; sessions never cross this boundary. */
  scope: SessionScope;
  /** Display name shown in the panel / portal header. */
  displayName: string;
  /** Login identifier (email, or username for `users`). */
  login: string;
  /** Roles granted to the account (empty for members). */
  roles: string[];
}

/** Session payload returned by `auth.login` / `auth.session`. */
export interface SessionPayload {
  /** CSRF token for state-changing RPC calls. */
  csrfToken: string;
  /** ISO 8601 UTC expiry of the session. */
  expiresAt: string;
  /** Signed-in account, or `null` when anonymous. */
  account: SessionAccount | null;
}

/** Error thrown when the server returns a JSON-RPC error object. */
export class RpcError extends Error {
  /**
   * @param code - JSON-RPC error code (e.g. `-32001` unauthenticated).
   * @param message - human-readable message from the server.
   * @param data - optional structured detail attached by the server.
   */
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

/** A single JSON-RPC 2.0 request object. */
export interface RpcRequest {
  jsonrpc: "2.0";
  method: string;
  params: Record<string, unknown>;
  id: number;
}

/** A single JSON-RPC 2.0 response object. */
export interface RpcResponse {
  jsonrpc: "2.0";
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
  id: number | null;
}

let requestSeq = 0;

/**
 * Builds a JSON-RPC 2.0 request payload.
 * @param method - categorized method name, e.g. `article.save`.
 * @param params - method parameters (default `{}`).
 * @returns the request object with a fresh numeric id.
 * @throws {Error} when `method` is not a categorized `<domain>.<action>` name.
 */
export function buildRpcPayload(method: string, params: Record<string, unknown> = {}): RpcRequest {
  if (!isRpcMethod(method)) {
    throw new Error(`Invalid RPC method name: ${method}`);
  }
  requestSeq += 1;
  return { jsonrpc: "2.0", method, params, id: requestSeq };
}

/**
 * Extracts the result from a JSON-RPC 2.0 response.
 * @param response - parsed response body.
 * @param id - request id the response must match.
 * @returns the `result` value.
 * @throws {RpcError} when the response carries an `error` object.
 * @throws {Error} when the response is malformed or the id does not match.
 */
export function parseRpcResponse(response: unknown, id: number): unknown {
  if (typeof response !== "object" || response === null || !("jsonrpc" in response)) {
    throw new Error("Malformed JSON-RPC response");
  }
  const res = response as RpcResponse;
  if (res.id !== id) {
    throw new Error(`JSON-RPC id mismatch: expected ${id}, got ${String(res.id)}`);
  }
  if (res.error !== undefined) {
    throw new RpcError(res.error.code, res.error.message, res.error.data);
  }
  if (!("result" in res)) {
    throw new Error("JSON-RPC response has neither result nor error");
  }
  return res.result;
}

/**
 * Calls one JSON-RPC method on the server.
 * @param method - categorized method name, e.g. `article.list`.
 * @param params - method parameters (default `{}`).
 * @param csrfToken - session CSRF token; sent as `x-csrf-token` when provided.
 * @param fetchImpl - fetch implementation (defaults to the global one; injectable for tests).
 * @returns the method result.
 * @throws {RpcError} on a server-side error, or {@link Error} on transport / protocol failures.
 */
export async function callRpc<T>(
  method: string,
  params: Record<string, unknown> = {},
  csrfToken?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const payload = buildRpcPayload(method, params);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (csrfToken !== undefined) {
    headers["x-csrf-token"] = csrfToken;
  }
  const res = await fetchImpl("/api/rpc", {
    method: "POST",
    headers,
    credentials: "same-origin",
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`RPC transport failed: HTTP ${res.status}`);
  }
  const body: unknown = await res.json();
  return parseRpcResponse(body, payload.id) as T;
}

/**
 * Loads the current session for one scope (`auth.session`).
 * @param scope - `users` (panel) or `members` (portal).
 * @param fetchImpl - fetch implementation (defaults to the global one).
 * @returns the session payload, or `null` when not signed in.
 */
export async function loadSession(
  scope: SessionScope,
  fetchImpl: typeof fetch = fetch,
): Promise<SessionPayload | null> {
  const result = await callRpc<SessionPayload | null>("auth.session", { scope }, undefined, fetchImpl);
  return result;
}
