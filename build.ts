import tailwind from "bun-plugin-tailwind";
import { version } from "./package.json";

const buildId = `${version}-${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex")}`;
await Bun.write("dist/build-id.txt", buildId);
const result = await Bun.build({
  entrypoints: ["./src/client/index.tsx"],
  outdir: "./dist/client",
  naming: "[name].[ext]",
  target: "browser",
  minify: true,
  plugins: [tailwind],
  define: { BUILD_ID: JSON.stringify(buildId) },
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
console.log(`Built ${buildId}`);
