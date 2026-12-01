/**
 * Static file server for the built mockup. Preview-only: Phase 1 serves
 * `dist/client` through Nginx.
 */
const root = new URL("../dist/mockup/", import.meta.url).pathname;
const port = Number(process.env.MOCKUP_PORT ?? 4173);

Bun.serve({
  port,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    const safe = pathname.replace(/\.\.+/g, "").replace(/^\/+/, "");
    const file = Bun.file(root + (safe || "index.html"));
    if (await file.exists()) return new Response(file);
    return new Response(Bun.file(`${root}index.html`), { headers: { "content-type": "text/html" } });
  },
});

console.log(`AlumniGrad mockup on http://localhost:${port}`);
