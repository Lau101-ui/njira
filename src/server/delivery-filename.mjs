/**
 * Restrict user-supplied filenames before placing them in HTTP headers.
 * Keep the result ASCII and remove header/quoted-string delimiters.
 */
export function safeOriginalName(value) {
  const base = String(value).normalize("NFKC")
    .replaceAll("/", "_")
    .replaceAll("\\", "_")
    .replace(/[\u0000-\u001f\u007f]/g, "_")
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .replace(/["';%]/g, "_")
    .trim()
    .slice(0, 120);
  return base && base !== "." && base !== ".." ? base : "delivery-file";
}
