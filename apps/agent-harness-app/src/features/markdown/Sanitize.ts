// Model text, tool output and extracted documents are untrusted. The renderer never builds HTML from them: react-markdown makes React
// elements (raw HTML in the text stays text), so a script tag or an event handler has no way in. What is left to decide is where a link
// or an image may point.

const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** The URL when a link may use it, else null: only http, https and mailto (no javascript:, data:, file:, vbscript:, blob:). */
export function safeLinkUrl(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed.startsWith("#")) {
    return trimmed;
  }
  // control characters and spaces inside the scheme are how `java\tscript:` slips past a naive check
  if (/[\u0000- \u007f]/.test(trimmed.split(":")[0] ?? "") && trimmed.includes(":")) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    return LINK_PROTOCOLS.has(parsed.protocol) ? trimmed : null;
  } catch {
    return null;
  }
}
