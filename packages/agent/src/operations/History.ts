/**
 * The history an operation is given: what the same operation (or a sibling) found before in this session, so it does not
 * repeat itself (the titles already given, the facts already known, the set loaded, earlier verdicts). The caller supplies a
 * reader (sessions implements it from the stored runs); `runOperation` bounds what it returns and hands it to the side call
 * only. It never reaches the main chat request, whose prefix stays as it was.
 */

/** One thing found before. */
export type HistoryItem = {
  /** What it is: a `title`, a `fact`, a `loaded` item, a `verdict`. The reader's word. */
  readonly kind: string;
  readonly text: string;
  /** The run it came from. */
  readonly runId?: string;
};

export interface IOperationHistory {
  /** The latest items for the operation, newest first, at most `limit` (the reader may return fewer). */
  recent(query: { readonly operation: string; readonly sessionId: string; readonly timelineId: string; readonly limit: number }): Promise<readonly HistoryItem[]>;
}

/** How much history one call is given. */
export type HistoryBounds = { readonly maxItems: number; readonly maxItemChars: number; readonly maxTotalChars: number };

export const DEFAULT_HISTORY_BOUNDS: HistoryBounds = Object.freeze({ maxItems: 10, maxItemChars: 300, maxTotalChars: 2000 });

/** `items` cut to the bounds: the newest first, each cut to its length, the list to its count and total size. */
export function boundedHistory(items: readonly HistoryItem[], bounds: HistoryBounds = DEFAULT_HISTORY_BOUNDS): readonly HistoryItem[] {
  const kept: HistoryItem[] = [];
  let total = 0;
  for (const item of items) {
    if (kept.length >= bounds.maxItems) {
      break;
    }
    const text = item.text.length > bounds.maxItemChars ? item.text.slice(0, bounds.maxItemChars) : item.text;
    if (total + text.length > bounds.maxTotalChars) {
      break;
    }
    total += text.length;
    kept.push({ ...item, text });
  }
  return kept;
}

/** The block of text for a side call's user message; empty when there is no history. */
export function historyBlock(items: readonly HistoryItem[]): string {
  if (items.length === 0) {
    return "";
  }
  const lines = items.map((item) => JSON.stringify({ kind: item.kind, text: item.text }));
  return `<history>\n${lines.join("\n")}\n</history>\n\n`;
}
