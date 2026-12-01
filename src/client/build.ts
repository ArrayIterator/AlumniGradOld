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
 */
import tailwind from "bun-plugin-tailwind";
import pkg from "../../package.json";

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
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

console.log(`client built (${buildId}): ${result.outputs.length} files -> dist/client`);
