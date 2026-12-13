/**
 * The defaults of compaction, in one place: every site that fills in a setting the caller left out imports them (the
 * conversation graph, the registry agent, a session type's graph, the seed). `Summarize` itself keeps its own literals
 * until its file is split.
 */

/** The share of the model's context window a conversation may fill before it is summarised. */
export const OVER_RATIO = 0.7;
/** The token count past which the earlier turns are summarised, besides the ratio. */
export const SUMMARIZE_OVER_TOKENS = 120_000;
/** The last turns a summary leaves as they are (the turn in flight is the last). */
export const KEEP_RECENT_TURNS = 2;
/** The last batches of calls a summary inside a turn leaves as they are. */
export const KEEP_RECENT_BATCHES = 3;
