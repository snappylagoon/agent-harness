
export type HistoryItem = {
  readonly kind: string;
  readonly text: string;
  readonly runId?: string;
};

export interface IOperationHistory {
  recent(query: { readonly operation: string; readonly sessionId: string; readonly timelineId: string; readonly limit: number }): Promise<readonly HistoryItem[]>;
}

export type HistoryBounds = { readonly maxItems: number; readonly maxItemChars: number; readonly maxTotalChars: number };

export const DEFAULT_HISTORY_BOUNDS: HistoryBounds = Object.freeze({ maxItems: 10, maxItemChars: 300, maxTotalChars: 2000 });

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

export function historyBlock(items: readonly HistoryItem[]): string {
  if (items.length === 0) {
    return "";
  }
  const lines = items.map((item) => JSON.stringify({ kind: item.kind, text: item.text }));
  return `<history>\n${lines.join("\n")}\n</history>\n\n`;
}
