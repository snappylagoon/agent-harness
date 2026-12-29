import { z } from "zod";

import { sparseObject } from "../Base";
import { MemoryLabelsModeSchema } from "../MemoryLabels";


export const MEMORY_VISIBILITY = { Session: "session", Owner: "owner", Tenant: "tenant" } as const;
export type MemoryVisibility = (typeof MEMORY_VISIBILITY)[keyof typeof MEMORY_VISIBILITY];
export const MemoryVisibilitySchema = z.enum(MEMORY_VISIBILITY);

export const RECALL_SOURCES = { Session: "session", Tenant: "tenant" } as const;
export type RecallSources = (typeof RECALL_SOURCES)[keyof typeof RECALL_SOURCES];
export const RecallSourcesSchema = z.enum(RECALL_SOURCES);

export const HISTORY_STRATEGY = {
  Window: "window",
  Summarize: "summarize",
} as const;
export type HistoryStrategy = (typeof HISTORY_STRATEGY)[keyof typeof HISTORY_STRATEGY];
export const HistoryStrategySchema = z.enum(HISTORY_STRATEGY);

// When memory.extract runs: after the turn is final (default) or inside the turn, before it ends.
export const MEMORY_TIMING = { AfterTurn: "after_turn", InTurn: "in_turn" } as const;
export type MemoryTiming = (typeof MEMORY_TIMING)[keyof typeof MEMORY_TIMING];
export const MemoryTimingSchema = z.enum(MEMORY_TIMING);

export function memoryTimingOf(options: { readonly timing?: MemoryTiming | undefined } | null | undefined): MemoryTiming {
  return options?.timing ?? MEMORY_TIMING.AfterTurn;
}

export const APPLY_CHECKPOINTS = {
  OnThreshold: "on_threshold",
  OnCadence: "on_cadence",
} as const;
export type ApplyCheckpoints = (typeof APPLY_CHECKPOINTS)[keyof typeof APPLY_CHECKPOINTS];
export const ApplyCheckpointsSchema = z.enum(APPLY_CHECKPOINTS);

/** What starts a compaction: a share of the model's window, or a fixed number of input tokens. */
export const TRIGGER_MODE = { Window: "window", EveryTokens: "every_tokens" } as const;
export type TriggerMode = (typeof TRIGGER_MODE)[keyof typeof TRIGGER_MODE];
export const TriggerModeSchema = z.enum(TRIGGER_MODE);

const RegistryLabelSchema = z.strictObject({ name: z.string().min(1), description: z.string() }).readonly();

export const DEFAULT_MEMORY_KINDS: readonly string[] = ["fact", "preference", "decision", "procedure"];

const GUIDANCE_CHARS = 4000;
const TITLE_GUIDANCE_CHARS = 1000;

export const TitleOptionsSchema = sparseObject({
  guidance: z.string().max(TITLE_GUIDANCE_CHARS).optional(),
}).readonly();

export const MemoryExtractOptionsSchema = sparseObject({
  kinds: z.array(z.string().min(1)).min(1).readonly().optional(),
  max_items: z.number().int().min(1).optional(),
  visibility: MemoryVisibilitySchema.optional(),
  timing: MemoryTimingSchema.optional(),
  labels: sparseObject({
    mode: MemoryLabelsModeSchema.optional(),
    kinds: z.array(RegistryLabelSchema).readonly().optional(),
    tags: z.array(RegistryLabelSchema).readonly().optional(),
  }).readonly().optional(),
}).readonly();

export const MemoryRecallOptionsSchema = sparseObject({
  sources: RecallSourcesSchema.optional(),
  candidates: z.number().int().min(1).max(100).optional(),
  min_relevance: z.number().min(0).max(1).optional(),
  max_items: z.number().int().min(1).optional(),
  max_tokens: z.number().int().min(1).optional(),
  judge: z.boolean().optional(),
}).readonly();

export const MemoryResolveOptionsSchema = sparseObject({
  same_above: z.number().min(0).max(1).optional(),
  ask_above: z.number().min(0).max(1).optional(),
  candidates: z.number().int().min(1).max(20).optional(),
}).readonly();

export const GuidanceOptionsSchema = sparseObject({
  guidance: z.string().max(GUIDANCE_CHARS).optional(),
}).readonly();

export const CompactionOptionsSchema = sparseObject({
  replay_history: z.boolean().describe("Also replay history when a new external native session starts without a harness switch. Harness switches and missing-session recovery always hand off the context the target has not seen. Resumed native history is not duplicated.").optional(),
  trigger_mode: TriggerModeSchema.describe("What starts a compaction: window (a share of the model's input limit) or every_tokens (a fixed input size).").optional(),
  trigger_ratio: z.number().min(0.3).max(0.95).describe("Share of the model's input limit for the window mode (0.3 to 0.95).").optional(),
  trigger_tokens: z.number().int().min(1).describe("Input tokens for the every_tokens mode. Required with that mode.").optional(),
  recent_tokens: z.number().int().min(1).describe("Recent content kept as it is, by size.").optional(),
  long_turn_tokens: z.number().int().min(1).describe("A turn over this size is a long turn: it gets a turn summary.").optional(),
  block_max_tokens: z.number().int().min(1).describe("Largest compact block.").optional(),
  strategy: HistoryStrategySchema.describe("How earlier conversation history is trimmed: summarize compacts older turns into a summary; window drops turns outside a token window.").optional(),
  window_tokens: z.number().int().min(1).describe("Maximum history tokens kept when strategy is window.").optional(),
  summarize_over_tokens: z.number().int().min(1).describe("Optional fixed token cap in addition to the active model's context window ratio. Blank follows the model's context window.").optional(),
  keep_recent_turns: z.number().int().min(1).describe("Recent turns kept verbatim during compaction (falls back to 1 when the kept turns alone exceed the active model's window).").optional(),
  over_ratio: z.number().min(0.3).max(0.95).describe("Share of the active model's context window at which automatic compaction triggers (0.3 to 0.95).").optional(),
  keep_recent_batches: z.number().int().min(1).describe("Recent tool-call batches kept verbatim when compacting inside a single long turn.").optional(),
  apply_checkpoints: ApplyCheckpointsSchema.describe("When a stored checkpoint replaces the turns it covers: on_threshold only once the history is over the size threshold; on_cadence as soon as a checkpoint is ready, at the next turn start. Default on_threshold.").optional(),
  prune_tool_outputs: z.boolean().describe("Cut tool results older than the recent batches, and drop repeated skill payloads, before a summary is made. Default off.").optional(),
})
  .superRefine((options, ctx) => {
    if (options.trigger_mode !== TRIGGER_MODE.EveryTokens) return;
    const { trigger_tokens: trigger, recent_tokens: recent, block_max_tokens: block } = options;
    if (trigger === undefined) {
      ctx.addIssue({ code: "custom", path: ["trigger_tokens"], message: `trigger_tokens is required when trigger_mode is ${TRIGGER_MODE.EveryTokens}` });
    } else if (recent !== undefined && block !== undefined && recent + block >= trigger) {
      ctx.addIssue({ code: "custom", path: ["trigger_tokens"], message: "recent_tokens plus block_max_tokens leaves no free space below trigger_tokens" });
    }
  })
  .readonly();

export const SessionSummaryOptionsSchema = sparseObject({
  every_turns: z.number().int().min(1).describe("Store a background checkpoint summary once this many turns are not yet covered by one. Blank: not by turn count.").optional(),
  every_messages: z.number().int().min(1).describe("Store a background checkpoint summary once this many messages are not yet covered by one. Blank: not by message count.").optional(),
  every_tokens: z.number().int().min(1).describe("Store a background checkpoint summary once the uncovered turns hold about this many tokens. Blank: not by token count.").optional(),
}).readonly();

export const TurnSummaryOptionsSchema = sparseObject({
  timing: MemoryTimingSchema.optional(),
}).readonly();

export const CommitSummaryOptionsSchema = sparseObject({}).readonly();

export const CatalogueOptionsSchema = sparseObject({
  recent: z.number().int().min(0).optional(),
  recent_chars: z.number().int().min(1).optional(),
  max_picks: z.number().int().min(1).optional(),
  skip_when_at_most: z.number().int().min(0).describe("Make no model call when the unloaded tools plus on-demand skills number at most this many: all of them are loaded or shown. 0 (default): always pick.").optional(),
}).readonly();
