/** Reciprocal rank fusion: the ids of several ranked lists, best first, by the sum of 1 / (k + rank). A tie keeps the id of the earlier list first. */
export function rrf(lists: readonly (readonly string[])[], k = 60): string[] {
  const score = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, index) => score.set(id, (score.get(id) ?? 0) + 1 / (k + index + 1)));
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** The words of a text, lower case: what the minimal text path matches. */
export function wordsOf(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
}

/** How many words of `query` the text holds (a word matches as a part of a word): 0 means no match. */
export function textScore(query: readonly string[], text: string): number {
  const lower = text.toLowerCase();
  return query.reduce((sum, word) => sum + (lower.includes(word) ? 1 : 0), 0);
}
