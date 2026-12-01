import type { Database } from "bun:sqlite";
import { getContent, getModules } from "./db";
import { rpc } from "./rpc";
import { renderPage } from "./ssr";
import type { PageData } from "../shared/types";

export function createApp(db: Database, siteUrl: string) {
  const origin = new URL(siteUrl);
  if (!["http:", "https:"].includes(origin.protocol) || origin.username || origin.password ||
      origin.pathname !== "/" || origin.search || origin.hash) throw new Error("SITE_URL must be an HTTP(S) origin");

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === "/api/rpc") {
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
      if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return new Response("Unsupported Media Type", { status: 415 });
      let input: unknown;
      try { input = await request.json(); } catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
      const result = rpc(input, getModules(db));
      return result === undefined ? new Response(null, { status: 204 }) : Response.json(result);
    }
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    if (url.pathname === "/assets/index.js" || url.pathname === "/assets/index.css") {
      const file = Bun.file(`dist/client/${url.pathname.slice("/assets/".length)}`);
      if (!await file.exists()) return new Response("Not Found", { status: 404 });
      return new Response(request.method === "HEAD" ? null : file, { headers: { "Content-Type": url.pathname.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
    }
    const modules = getModules(db);
    let page: PageData | undefined;
    if (url.pathname === "/") {
      page = { title: "AlumniGrad | Alumni community", description: "Connect with your alumni community on AlumniGrad.", path: "/", body: "", modules };
    } else if (url.pathname === "/forum" && modules.forum) {
      page = { title: "Forum | AlumniGrad", description: "Join the alumni community conversation.", path: "/forum", body: "The forum is coming soon.", modules };
    } else {
      const match = /^\/(articles|pages|events)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(url.pathname);
      if (match && (match[1] !== "events" || modules.events)) {
        const content = getContent(db, match[1]!, match[2]!);
        if (content) page = { ...content, path: url.pathname, modules };
      }
    }
    if (!page) return new Response("Not Found", { status: 404 });
    const html = renderPage(page, origin.href);
    return new Response(request.method === "HEAD" ? null : html, {
      headers: { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin" },
    });
  };
}
