import type { Modules } from "../shared/types";

export function rpc(input: unknown, modules: Modules): unknown {
  if (Array.isArray(input)) {
    if (!input.length) return error(null, -32600, "Invalid Request");
    const responses = input.map((item) => rpcOne(item, modules)).filter((item) => item !== undefined);
    return responses.length ? responses : undefined;
  }
  return rpcOne(input, modules);
}

function error(id: string | number | null, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function rpcOne(input: unknown, modules: Modules) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return error(null, -32600, "Invalid Request");
  const request = input as Record<string, unknown>;
  const validId = request.id === undefined || request.id === null || typeof request.id === "string" ||
    (typeof request.id === "number" && Number.isFinite(request.id));
  if (request.jsonrpc !== "2.0" || typeof request.method !== "string" || !validId ||
      (request.params !== undefined && (request.params === null || typeof request.params !== "object"))) {
    return error(null, -32600, "Invalid Request");
  }
  if (request.id === undefined) return undefined;
  const id = request.id as string | number | null;
  if (request.method === "modules.list") return { jsonrpc: "2.0", id, result: modules };
  return error(id, -32601, "Method not found");
}
