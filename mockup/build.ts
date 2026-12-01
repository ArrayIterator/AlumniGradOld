/**
 * Builds the Phase 0 clickable mockup into `dist/mockup` with `Bun.build`
 * and Tailwind CSS v4. Theme `.hbs` files are bundled as text so the
 * preview renders the real templates from `themes/default/`.
 */
import tailwind from "bun-plugin-tailwind";
import pkg from "../package.json";

const buildId = `${pkg.version}-${Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString("hex")}`;

const result = await Bun.build({
  entrypoints: ["./mockup/index.html"],
  outdir: "./dist/mockup",
  plugins: [tailwind],
  minify: process.env.NODE_ENV === "production",
  sourcemap: "linked",
  loader: { ".hbs": "text" },
  define: {
    BUILD_ID: JSON.stringify(buildId),
    "process.env.NODE_ENV": JSON.stringify(process.env.NODE_ENV ?? "development"),
  },
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

console.log(`mockup built (${buildId}): ${result.outputs.length} files -> dist/mockup`);
