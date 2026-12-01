/**
 * Allowlist HTML sanitizer for rich text authored in the panel (Quill output). Runs on save so
 * themes can print bodies with `{{{entry.body}}}`. Uses Bun's streaming `HTMLRewriter`.
 */

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "hr",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "sub",
  "sup",
  "blockquote",
  "pre",
  "code",
  "ul",
  "ol",
  "li",
  "a",
  "img",
  "figure",
  "figcaption",
  "span",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
]);

/** Elements removed together with their content. */
const DROPPED_TAGS = [
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "template",
  "svg",
  "math",
  "noscript",
  "link",
  "meta",
  "base",
];

const ALLOWED_ATTRS: Record<string, readonly string[]> = {
  a: ["href", "title", "rel", "target"],
  img: ["src", "alt", "title", "width", "height"],
  th: ["colspan", "rowspan"],
  td: ["colspan", "rowspan"],
  ol: ["start"],
  "*": ["class"],
};

/** True for `http(s)`, `mailto`, root-relative and fragment URLs. */
export function isSafeUrl(url: string): boolean {
  const value = url.trim();
  return (
    /^(https?:|mailto:)/i.test(value) ||
    (value.startsWith("/") && !value.startsWith("//")) ||
    value.startsWith("#")
  );
}

/** Returns sanitized HTML containing only allowlisted tags, attributes and URL schemes. */
export async function sanitizeHtml(html: string): Promise<string> {
  const rewriter = new HTMLRewriter()
    .on(DROPPED_TAGS.join(","), { element: (el) => void el.remove() })
    .on("*", {
      element(el) {
        const tag = el.tagName.toLowerCase();
        if (DROPPED_TAGS.includes(tag)) {
          return;
        }
        if (!ALLOWED_TAGS.has(tag)) {
          el.removeAndKeepContent();
          return;
        }
        const allowed = new Set([...(ALLOWED_ATTRS[tag] ?? []), ...(ALLOWED_ATTRS["*"] ?? [])]);
        for (const [name, value] of [...el.attributes]) {
          const keep = allowed.has(name) && (name !== "href" && name !== "src" ? true : isSafeUrl(value));
          if (!keep) {
            el.removeAttribute(name);
          }
        }
        if (tag === "a" && el.getAttribute("target")) {
          el.setAttribute("rel", "noopener noreferrer");
        }
      },
    })
    .onDocument({ comments: (c) => void c.remove() });
  return rewriter.transform(new Response(html)).text();
}
