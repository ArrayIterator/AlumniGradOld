declare module "*.hbs" {
  const source: string;
  export default source;
}

/** Build identifier injected by `Bun.build` `define` (`<version>-<hex>`). */
declare const BUILD_ID: string;

declare module "*.css" {
  const source: string;
  export default source;
}
