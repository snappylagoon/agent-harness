import { z } from "zod";

import { sparseObject } from "../Base";
import { MemoryLabelsModeSchema } from "../MemoryLabels";

/**
 * The typed options of each operation: what its aspect and its overrides may set besides `enabled`, the executors, the
 * prompt and the budget. Every schema is sparse (a field left out inherits) and strict (an unknown key is refused: there is
 * no free record). The table in `Names.ts` names which schema belongs to which aspect and operation.
 */

/** Who finds a kept fact in a search across sessions. */
export const MEMORY_VISIBILITY = { Session: "session", Owner: "owner", Tenant: "tenant" } as const;
export type MemoryVisibility = (typeof MEMORY_VISIBILITY)[keyof typeof MEMORY_VISIBILITY];
export const MemoryVisibilitySchema = z.enum(MEMORY_VISIBILITY);

/** Where recall's candidate facts come from: the session's own, or also the agent's tenant-wide scope. */
export const RECALL_SOURCES = { Session: "session", Tenant: "tenant" } as const;
export type RecallSources = (typeof RECALL_SOURCES)[keyof typeof RECALL_SOURCES];
export const RecallSourcesSchema = z.enum(RECALL_SOURCES);

/** How much of the stored transcript a turn starts from. */
export const HISTORY_STRATEGY = {
  /** The earliest whole turns are dropped to fit. */
  Window: "window",
  /** The earlier turns are replaced by a summary. */
  Summarize: "summarize",
} as const;
export type HistoryStrategy = (typeof HISTORY_STRATEGY)[keyof typeof HISTORY_STRATEGY];
export const HistoryStrategySchema = z.enum(HISTORY_STRATEGY);

/** A label of the registry as the extraction is told of it. */
const RegistryLabelSchema = z.strictObject({ name: z.string().min(1), description: z.string() }).readonly();

/** What `memory.extract` lists when no kinds are given. */
export const DEFAULT_MEMORY_KINDS: readonly string[] = ["fact", "preference", "decision", "procedure"];

const GUIDANCE_CHARS = 4000;
const TITLE_GUIDANCE_CHARS = 1000;

/** `title`: `guidance` is background the title call is given (with the agent's system prompt), never an instruction it follows. */
export const TitleOptionsSchema = sparseObject({
  guidance: z.string().max(TITLE_GUIDANCE_CHARS).optional(),
}).readonly();

/**
 * `memory.extract`, and the memory aspect's own options. A kind is any name; a fact of a kind outside `kinds` is not kept.
 * `visibility` is who finds a fact in a search across sessions (`session` nobody, `owner`, `tenant`). `labels.mode` is what
 * the model may do with labels: `off`, `existing` (the registry's), `create` (also new ones).
 */
export const MemoryExtractOptionsSchema = sparseObject({
  kinds: z.array(z.string().min(1)).min(1).readonly().optional(),
  /** The most facts kept; the oldest are superseded. */
  max_items: z.number().int().min(1).optional(),
  visibility: MemoryVisibilitySchema.optional(),
  labels: sparseObject({
    mode: MemoryLabelsModeSchema.optional(),
    /** The registry as a turn hands it to the extraction (`FactLabels`): the session side fills these in for each turn, a layer does not set them. */
    kinds: z.array(RegistryLabelSchema).readonly().optional(),
    tags: z.array(RegistryLabelSchema).readonly().optional(),
  }).readonly().optional(),
}).readonly();

/**
 * `memory.recall`: the session side finds `candidates` kept facts above `min_relevance`; a model judges them (`judge`) and
 * what fits `max_items` and `max_tokens` is injected. `sources` is where candidates come from.
 */
export const MemoryRecallOptionsSchema = sparseObject({
  sources: RecallSourcesSchema.optional(),
  candidates: z.number().int().min(1).max(100).optional(),
  min_relevance: z.number().min(0).max(1).optional(),
  max_items: z.number().int().min(1).optional(),
  max_tokens: z.number().int().min(1).optional(),
  judge: z.boolean().optional(),
}).readonly();

/**
 * `memory.resolve`: at or above `same_above` (cosine) a fact joins the cluster of the same fact with no model call; between
 * `ask_above` and `same_above` a judge compares it with the `candidates` nearest clusters; below, it is a cluster of its own.
 */
export const MemoryResolveOptionsSchema = sparseObject({
  same_above: z.number().min(0).max(1).optional(),
  ask_above: z.number().min(0).max(1).optional(),
  candidates: z.number().int().min(1).max(20).optional(),
}).readonly();

/** `decisions` and `permission`: `guidance` is the host's policy or the question's background, in words. */
export const GuidanceOptionsSchema = sparseObject({
  guidance: z.string().max(GUIDANCE_CHARS).optional(),
}).readonly();

/**
 * `summaries.session`: how a long conversation is kept in reach. `strategy` is what a turn starts from (`window` or
 * `summarize`); past `over_ratio` of the called model's window the earlier tool batches are summarised and the last
 * `keep_recent_batches` kept; `keep_recent_turns` turns stay whole.
 */
export const SessionSummaryOptionsSchema = sparseObject({
  strategy: HistoryStrategySchema.optional(),
  /** `window`: the most a turn starts from. */
  window_tokens: z.number().int().min(1).optional(),
  /** `summarize`: the size past which earlier turns are replaced. */
  summarize_over_tokens: z.number().int().min(1).optional(),
  keep_recent_turns: z.number().int().min(0).optional(),
  over_ratio: z.number().min(0.3).max(0.95).optional(),
  keep_recent_batches: z.number().int().min(1).optional(),
}).readonly();

/** `summaries.turn`: nothing to set beyond the common fields. */
export const TurnSummaryOptionsSchema = sparseObject({}).readonly();

/** `catalogue.select`: the last `recent` messages, each cut to `recent_chars`, go with the request; `max_picks` caps a reranker's picks. */
export const CatalogueOptionsSchema = sparseObject({
  recent: z.number().int().min(0).optional(),
  recent_chars: z.number().int().min(1).optional(),
  /** The most tools a reranker loads in one turn (an entry's own `max_picks` wins). */
  max_picks: z.number().int().min(1).optional(),
}).readonly();
