/**
 * Builds the production panel + portal client into `dist/client` with
 * `Bun.build` and Tailwind CSS v4.
 *
 * The `BUILD_ID` (`<version>-<CSPRNG_hex>`) is generated once per build and
 * injected via `define`, so it is stable for the whole build — the
 * `BroadcastChannel` name (`alumnigrad:<BUILD_ID>`) therefore survives across
 * tabs until the next deploy, unlike a per-process id. Output is static files
 * on disk for Nginx; nothing is embedded in the server binary.
 *
 * Usage: `bun src/client/build.ts` (add `NODE_ENV=production` for minified output).
 * The Vercel entrypoint (`server.ts`) also calls {@link buildClient} at boot when
 * `dist/client` is missing (e.g. the build step did not run), so the panel and
 * portal still work on a serverless deployment.
 */
import tailwind from "bun-plugin-tailwind";
import pkg from "../../package.json";

/** Result of one client build: the injected build id plus the emitted files. */
export interface ClientBuildResult {
  /** `<version>-<CSPRNG_hex>` injected as `BUILD_ID` into the bundle. */
  buildId: string;
  /** Number of files `Bun.build` wrote to `dist/client`. */
  outputs: number;
}

/**
 * Runs one client build into `dist/client`.
 * @returns the build id and the number of emitted files.
 * @throws when `Bun.build` fails; the build logs are written to stderr first.
 */
export async function buildClient(): Promise<ClientBuildResult> {
  const buildId = `${pkg.version}-${Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString("hex")}`;
  const result = await Bun.build({
    entrypoints: ["./src/client/main.tsx"],
    outdir: "./dist/client",
    target: "browser",
    plugins: [tailwind],
    minify: process.env.NODE_ENV === "production",
    sourcemap: "linked",
    define: {
      BUILD_ID: JSON.stringify(buildId),
      "process.env.NODE_ENV": JSON.stringify(process.env.NODE_ENV ?? "development"),
    },
  });
  if (!result.success) {
    for (const log of result.logs) {
      console.error(log);
    }
    throw new Error("client build failed");
  }
  return { buildId, outputs: result.outputs.length };
}

if (import.meta.main) {
  try {
    const { buildId, outputs } = await buildClient();
    console.log(`client built (${buildId}): ${outputs} files -> dist/client`);
  } catch {
    process.exit(1);
  }
}
