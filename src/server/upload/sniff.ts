/**
 * MIME sniffing from magic bytes. The declared `Content-Type` of an upload is never
 * trusted on its own: the first bytes of the file must agree with a known signature
 * before the upload is accepted, and the sniffed type must match the declared type's
 * family (image / document / archive). SVG is text, so it is validated as XML instead.
 */

/** MIME type the sniffer can identify, or `null` when the bytes are unrecognized. */
export type SniffedMime =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp"
  | "image/avif"
  | "image/svg+xml"
  | "application/pdf"
  | "application/zip"
  | "text/plain";

/** Families used to compare a sniffed type against a declared one. */
export const MIME_FAMILIES: Record<string, string> = {
  "image/png": "image",
  "image/jpeg": "image",
  "image/gif": "image",
  "image/webp": "image",
  "image/avif": "image",
  "image/svg+xml": "image",
  "application/pdf": "document",
  "application/zip": "archive",
  "text/plain": "text",
};

/** Magic-byte signatures, checked in order (longest first where prefixes overlap). */
const SIGNATURES: { mime: SniffedMime; bytes: number[] }[] = [
  { mime: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { mime: "image/gif", bytes: [0x47, 0x49, 0x46, 0x38] },
  { mime: "image/webp", bytes: [0x52, 0x49, 0x46, 0x46] },
  { mime: "image/avif", bytes: [0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66] },
  { mime: "application/pdf", bytes: [0x25, 0x50, 0x44, 0x46] },
  { mime: "application/zip", bytes: [0x50, 0x4b, 0x03, 0x04] },
];

/**
 * Sniffs the MIME type of the leading bytes of a file.
 * @param head - first bytes of the file (at least 12 bytes when available).
 * @returns the identified MIME type, or `null` when nothing matches.
 */
export function sniffMime(head: Uint8Array): SniffedMime | null {
  for (const { mime, bytes } of SIGNATURES) {
    if (head.length >= bytes.length && bytes.every((b, i) => head[i] === b)) {
      // RIFF is also AVI/WAV; only accept it as WebP when the WEBP marker follows.
      if (mime === "image/webp") {
        if (
          head.length < 12 ||
          head[8] !== 0x57 ||
          head[9] !== 0x45 ||
          head[10] !== 0x42 ||
          head[11] !== 0x50
        ) {
          continue;
        }
      }
      return mime;
    }
  }
  // SVG and plain text are identified from their content, not magic bytes.
  const text = new TextDecoder("utf-8", { fatal: false }).decode(head.slice(0, 512)).trimStart();
  if (/^<\?xml|^<svg[\s>]/.test(text)) {
    return "image/svg+xml";
  }
  if (
    text.length > 0 &&
    [...text].every((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code <= 0x7e);
    })
  ) {
    return "text/plain";
  }
  return null;
}

/**
 * Checks a declared MIME type against the sniffed one. Only an exact match passes
 * (plus the `image/jpg` alias for `image/jpeg`); a declared type from another
 * family — or another type in the same family, such as a JPEG masquerading as a
 * PNG — is rejected, because the sniffed bytes are authoritative.
 * @returns an error message, or `null` when the types agree.
 */
export function checkMime(declared: string, sniffed: SniffedMime | null): string | null {
  if (sniffed === null) {
    return "File type could not be identified from its contents.";
  }
  const declaredBase = declared.split(";")[0]?.trim().toLowerCase() ?? "";
  const normalized = declaredBase === "image/jpg" ? "image/jpeg" : declaredBase;
  if (normalized === sniffed) {
    return null;
  }
  return `Declared type ${declaredBase} does not match the file contents (${sniffed}).`;
}
