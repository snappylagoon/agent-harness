export const AiMessageSource = {
  Request: "request",
  Model: "model",
  Tools: "tools",
  Step: "step",
  Repair: "repair",
  Closing: "closing",
  Summary: "summary",
  Steer: "steer",
} as const;
export type AiMessageSource = (typeof AiMessageSource)[keyof typeof AiMessageSource];

export const WORK_BOUNDARY_EXTENSION = "work_boundary";
export const SUMMARIZED_EXTENSION = "summarized";
export const REPAIR_REQUESTED_EXTENSION = "repair_requested";
export const SUMMARY_FAILED_EXTENSION = "summary_failed";
export const CONTEXT_COMPACTED_EXTENSION = "context_compacted";
/** A wire-only separator: a compaction that failed. The step record that says so is not sent, so the API turns it into this. */
export const COMPACTION_FAILED_SEPARATOR = "compaction_failed";

/** What the pairing of compactions needs to know of one step record. */
export type CompactionRecord<K> = {
  readonly key: K;
  readonly type: string;
  readonly tokensBefore: unknown;
  readonly tokensAfter: unknown;
  readonly summaryMessageId: string;
};

/**
 * A compaction has a separator in its turn's snapshot, but a stage 1 or 2 one (and a summarising one that kept no message id)
 * links to no place in the transcript. The step record written when it happened is that place. A `context_compacted` record
 * names its token counts, so it takes the free separator with the same counts. A `summarized` record whose summary message
 * is not already a separator's anchor takes the next free separator, in the order they were made. A separator no record
 * takes stays out of the map. `records` are the step records in sequence order.
 */
export function claimCompactions<K, S extends { readonly tokensBefore?: number | null; readonly tokensAfter?: number | null }>(
  records: readonly CompactionRecord<K>[],
  free: readonly S[],
  isAnchored: (summaryMessageId: string) => boolean,
): Map<K, S> {
  const claimed = new Map<K, S>();
  const taken = new Set<S>();
  for (const one of records) {
    if (one.type !== CONTEXT_COMPACTED_EXTENSION) continue;
    const match = free.find((separator) => !taken.has(separator) && one.tokensBefore != null && (separator.tokensBefore ?? null) === one.tokensBefore && (separator.tokensAfter ?? null) === (one.tokensAfter ?? null));
    if (match !== undefined) {
      taken.add(match);
      claimed.set(one.key, match);
    }
  }
  const rest = free.filter((separator) => !taken.has(separator));
  for (const one of records) {
    if (one.type !== SUMMARIZED_EXTENSION || rest.length === 0 || isAnchored(one.summaryMessageId)) continue;
    claimed.set(one.key, rest.shift()!);
  }
  return claimed;
}
