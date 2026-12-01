/**
 * Streamable HTTP / SSE transport for `/api/mcp` (SKILL §7).
 *
 * The endpoint speaks the MCP JSON-RPC 2.0 protocol over plain HTTP POST:
 * `initialize`, `tools/list`, `tools/call`, `resources/list`, `prompts/list`.
 * A GET with `Accept: text/event-stream` opens an SSE stream that announces the
 * server and stays open for server-initiated notifications (tools list changes).
 * Every call is authenticated with a Bearer OAuth access token carrying the `mcp`
 * scope; the executor in `./declarations` enforces declarations and rules.
 */
import type { AppServices } from "../rpc/core";
import { executeTool, listDeclarations, type McpExecutorDeps } from "./declarations";

/** MCP protocol version this server speaks. */
export const MCP_PROTOCOL_VERSION = "2025-03-26";
/** Server identification sent in `initialize`. */
export const MCP_SERVER_INFO = { name: "alumnigrad-mcp", version: "0.1.0" } as const;

/** Dependencies of the MCP handler. */
export interface McpHandlerDeps extends AppServices {
  /** Dispatches internal RPC methods for `rpc`-bound tools. */
  dispatchRpc: McpExecutorDeps["dispatchRpc"];
}

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const bearer = (req: Request): string | null => {
  const header = req.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : null;
};

type JsonRpcCall = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

/**
 * Creates the `/api/mcp` fetch handler.
 * @returns a handler returning `null` for paths it does not own.
 */
export function createMcpHandler(deps: McpHandlerDeps) {
  const executor: McpExecutorDeps = { db: deps.db, limiter: deps.limiter, dispatchRpc: deps.dispatchRpc };
  return async (req: Request): Promise<Response | null> => {
    const url = new URL(req.url);
    if (url.pathname !== "/api/mcp") {
      return null;
    }
    if (req.method === "GET" && (req.headers.get("accept") ?? "").includes("text/event-stream")) {
      const stream = new ReadableStream({
        start(controller) {
          const send = (event: string, data: unknown): void => {
            controller.enqueue(
              new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
            );
          };
          send("message", {
            jsonrpc: "2.0",
            method: "notifications/message",
            params: { level: "info", data: "AlumniGrad MCP stream open." },
          });
        },
      });
      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        },
      });
    }
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }
    let call: JsonRpcCall;
    try {
      call = (await req.json()) as JsonRpcCall;
    } catch {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    const id = call.id ?? null;
    const reply = (result: unknown): Response => json({ jsonrpc: "2.0", id, result });
    const fail = (code: number, message: string): Response =>
      json({ jsonrpc: "2.0", id, error: { code, message } });
    const method = call.method ?? "";
    const params = call.params ?? {};
    if (method === "initialize") {
      return reply({
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: true }, resources: {}, prompts: {} },
        serverInfo: MCP_SERVER_INFO,
      });
    }
    if (method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (method === "tools/list") {
      const tools = (await listDeclarations(deps.db)).filter((d) => d.kind === "tool");
      return reply({
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema ?? { type: "object", properties: {} },
        })),
      });
    }
    if (method === "tools/call") {
      const name = typeof params.name === "string" ? params.name : "";
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      if (!name) {
        return fail(-32602, "tools/call requires a tool name.");
      }
      const outcome = await executeTool(executor, bearer(req), name, args);
      if (!outcome.ok) {
        return reply({
          content: [{ type: "text", text: outcome.error }],
          isError: true,
          ...(outcome.approvalId ? { approvalId: outcome.approvalId } : {}),
        });
      }
      return reply({ content: [{ type: "text", text: JSON.stringify(outcome.result) }] });
    }
    if (method === "resources/list") {
      const resources = (await listDeclarations(deps.db)).filter((d) => d.kind === "resource");
      return reply({
        resources: resources.map((r) => ({ uri: r.bindingTarget, name: r.name, description: r.description })),
      });
    }
    if (method === "prompts/list") {
      const prompts = (await listDeclarations(deps.db)).filter((d) => d.kind === "prompt");
      return reply({
        prompts: prompts.map((p) => ({ name: p.name, description: p.description })),
      });
    }
    return fail(-32601, `Method not found: ${method}`);
  };
}
