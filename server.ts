/**
 * Vercel entrypoint (Bun framework preset).
 *
 * Vercel detects this file when `vercel.json` sets `bunVersion: "1.x"` and
 * the project has a `bun.lock`: it runs the module once and routes every
 * request for the deployment to the single `Bun.serve()` call below. The
 * `fetch` handler is the same one the local `bun src/server/main.ts serve`
 * flow uses (`createApp` via `src/server/vercel.ts`), so routing, RPC, auth
 * and rendering are identical on both targets.
 *
 * Run it locally the same way Vercel does: `bun server.ts` (respects
 * `LISTEN`, `DATABASE_URL` and `APP_SECRET` like `main.ts`). The `port` and
 * `hostname` only apply locally — they do not configure the deployed
 * endpoint. Database initialization (migrate + seed) runs once per function
 * instance; requests arriving during it wait for the ready promise instead
 * of failing. See `docs/deploy-vercel.md` for prerequisites and limits.
 */
import { loadConfig } from "./src/server/config";
import { assertVercelDatabase, ensureClientBundle, initVercelApp } from "./src/server/vercel";

const config = loadConfig();
assertVercelDatabase(config);

/** Resolves to the initialized app; requests wait on it before being served. */
const ready = (async () => {
  await ensureClientBundle();
  return initVercelApp(config);
})();

const fetch = async (req: Request): Promise<Response> => {
  try {
    const { fetch: appFetch } = await ready;
    return await appFetch(req);
  } catch (error) {
    console.error(JSON.stringify({ level: "error", msg: "vercel init failed", error: String(error) }));
    return Response.json({ error: "Service temporarily unavailable" }, { status: 503 });
  }
};

/**
 * The one `Bun.serve()` call Vercel detects. Declared at module load (not
 * inside a callback) so the preset can find it; `maxRequestBodySize` matches
 * the local server in `src/server/main.ts`.
 */
const server =
  config.listen.kind === "unix"
    ? Bun.serve({ fetch, maxRequestBodySize: 64 * 1024 * 1024, unix: config.listen.path })
    : Bun.serve({
        fetch,
        maxRequestBodySize: 64 * 1024 * 1024,
        hostname: config.listen.hostname,
        port: config.listen.port,
      });

const where = config.listen.kind === "unix" ? `unix:${config.listen.path}` : server.url.href;
console.log(`AlumniGrad ${config.buildId} listening on ${where} (vercel entrypoint)`);
