
export const SNIPPET_RADIUS = 80;

const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

export function snippetAround(text: string, index: number, length: number, radius = SNIPPET_RADIUS): string {
  let start = Math.max(0, index - radius);
  let end = Math.min(text.length, index + length + radius);
  if (start > 0 && isLow(text.charCodeAt(start))) {
    start += 1;
  }
  if (end < text.length && isHigh(text.charCodeAt(end - 1))) {
    end -= 1;
  }
  const body = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${body}${end < text.length ? "…" : ""}`;
}

export function snippetOfTerms(text: string, terms: readonly string[], radius = SNIPPET_RADIUS): string {
  const lower = text.toLowerCase();
  let best: { index: number; length: number } | null = null;
  for (const term of terms) {
    const index = lower.indexOf(term);
    if (index >= 0 && (best === null || index < best.index)) {
      best = { index, length: term.length };
    }
  }
  return best === null ? snippetAround(text, 0, 0, radius * 2) : snippetAround(text, best.index, best.length, radius);
}
