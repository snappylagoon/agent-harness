
const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export function safeLinkUrl(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed.startsWith("#")) {
    return trimmed;
  }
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
