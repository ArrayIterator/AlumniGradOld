/** Loads a theme directory from disk into a validated, compiled {@link ThemeRuntime}. */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  createThemeRuntime,
  TEMPLATE_HIERARCHY,
  type TemplateName,
  type ThemeManifest,
  type ThemeRuntime,
  themeConfigDefaults,
  validateTheme,
} from "../../shared/theme";

/** A loaded theme. */
export interface LoadedTheme {
  manifest: ThemeManifest;
  runtime: ThemeRuntime;
}

/** Theme slugs are directory names; this pattern keeps them out of path traversal territory. */
export const THEME_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Reads `theme.json`, every known `*.hbs` template and `partials/*.hbs`, validates the set and compiles it.
 * @param version - cache-busting token appended to asset URLs.
 * @throws when the slug is malformed or the theme fails validation.
 */
export async function loadTheme(themesDir: string, slug: string, version: string): Promise<LoadedTheme> {
  if (!THEME_SLUG_PATTERN.test(slug)) throw new Error(`Invalid theme slug: ${slug}`);
  const dir = join(themesDir, slug);
  const manifest = (await Bun.file(join(dir, "theme.json")).json()) as ThemeManifest;
  const templates: Partial<Record<TemplateName, string>> = {};
  for (const name of Object.keys(TEMPLATE_HIERARCHY) as TemplateName[]) {
    const file = Bun.file(join(dir, `${name}.hbs`));
    if (await file.exists()) templates[name] = await file.text();
  }
  const partials: Record<string, string> = {};
  for (const file of await readdir(join(dir, "partials")).catch(() => [] as string[]))
    if (file.endsWith(".hbs"))
      partials[file.slice(0, -4)] = await Bun.file(join(dir, "partials", file)).text();
  const problems = validateTheme(
    manifest,
    new Set(Object.keys(templates) as TemplateName[]),
    new Set(Object.keys(partials)),
  );
  if (problems.length) throw new Error(`Theme "${slug}" is invalid: ${problems.join("; ")}`);
  const runtime = createThemeRuntime({
    templates,
    partials,
    assetUrl: (path) => `/assets/themes/${slug}/${path.replace(/^\/+/, "")}?v=${encodeURIComponent(version)}`,
    config: themeConfigDefaults(manifest),
  });
  return { manifest, runtime };
}
