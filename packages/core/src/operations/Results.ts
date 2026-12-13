import { z } from "zod";

import { AiCallerSchema } from "../Caller";
import { AiUsageSchema } from "../generation/Result";

/**
 * What an operation returns: a plain, frozen value, with what it cost and who ran it.
 *
 * Every result carries `usage` (summed over a repair, if there was one) and `address` (the `<provider>:<model>` that
 * answered), so a caller that stores a title or a summary can also record what it cost without asking the model again.
 */
const resultShape = {
  usage: AiUsageSchema,
  address: z.string().min(1),
  // Whom it was for: `usage` is theirs.
  caller: AiCallerSchema.nullable().default(null),
};

export const AiOperationResultSchema = z.strictObject(resultShape).readonly();
export type AiOperationResult = z.infer<typeof AiOperationResultSchema>;

export const AiTitleSchema = z.strictObject({ ...resultShape, text: z.string().min(1) }).readonly();
export type AiTitle = z.infer<typeof AiTitleSchema>;

/**
 * How a summary measured against its budget: the tokens aimed at, the tokens it is (rough count), and whether it is over
 * `target x 1.5` after the one request to tighten it. An over-budget summary is kept whole, never cut.
 */
const budgetShape = {
  targetTokens: z.number().int().min(1),
  tokens: z.number().int().min(0),
  overBudget: z.boolean(),
};

/** `text` stands in for the messages `covers`; `leftOut` says what it dropped. The messages themselves are not touched. */
export const AiSummarySchema = z
  .strictObject({
    ...resultShape,
    text: z.string().min(1),
    covers: z.array(z.string()).readonly(),
    leftOut: z.string().default(""),
    ...budgetShape,
    // The user messages (ids, in conversation order) the caller copies word for word after the summary: the ones the model
    // named that fit, and the latest of the span; the ones named that did not fit; the tokens the kept ones take.
    keepMessages: z.array(z.string()).readonly(),
    skippedMessages: z.array(z.string()).readonly(),
    // What the model wrote in `keep_messages` that is not an id of a user message of the span, after the one correction: dropped.
    droppedKeepIds: z.array(z.string()).readonly().default(() => []),
    keptTokens: z.number().int().min(0),
  })
  .readonly();
export type AiSummary = z.infer<typeof AiSummarySchema>;

/** One turn, condensed: its text, for search. */
export const AiTurnSummarySchema = z.strictObject({ ...resultShape, text: z.string().min(1), ...budgetShape }).readonly();
export type AiTurnSummary = z.infer<typeof AiTurnSummarySchema>;

export const AiFactSchema = z
  .strictObject({
    kind: z.string().min(1),
    text: z.string().min(1),
    fromMessages: z.array(z.string()).min(1).readonly(),
    // Short topic tags the model proposed, normalised (`modelTags`): never the platform's `repo:`.
    tags: z
      .array(z.string())
      .readonly()
      .default(() => []),
  })
  .readonly();
export type AiFact = z.infer<typeof AiFactSchema>;

/** What `factExtraction` found: none is a valid answer. */
export const AiFactsSchema = z
  .strictObject({
    ...resultShape,
    items: z
      .array(AiFactSchema)
      .readonly()
      .default(() => []),
  })
  .readonly();
export type AiFacts = z.infer<typeof AiFactsSchema>;

export const AiClassificationSchema = z
  .strictObject({ ...resultShape, label: z.string().min(1), reason: z.string().default("") })
  .readonly();
export type AiClassification = z.infer<typeof AiClassificationSchema>;

/** A yes or a no, and why. Python's `__bool__` is the `yes` field: `if (decision.yes)`. */
export const AiDecisionSchema = z
  .strictObject({ ...resultShape, yes: z.boolean(), reason: z.string().default("") })
  .readonly();
export type AiDecision = z.infer<typeof AiDecisionSchema>;

/** What `memoryRecall` chose: the ids of the facts worth adding, in the order they were given. None is an answer. */
export const AiRecallChoiceSchema = z
  .strictObject({
    ...resultShape,
    ids: z
      .array(z.string())
      .readonly()
      .default(() => []),
  })
  .readonly();
export type AiRecallChoice = z.infer<typeof AiRecallChoiceSchema>;

/**
 * What `memoryResolve` said of a new fact against the kept facts it was given, by their ids, in the order they were
 * given: the ones it says the same as, updates, or contradicts. An id in none of them is a different fact.
 */
export const AiResolutionSchema = z
  .strictObject({
    ...resultShape,
    same: z
      .array(z.string())
      .readonly()
      .default(() => []),
    updates: z
      .array(z.string())
      .readonly()
      .default(() => []),
    contradicts: z
      .array(z.string())
      .readonly()
      .default(() => []),
  })
  .readonly();
export type AiResolution = z.infer<typeof AiResolutionSchema>;

export type AiResolutionVerdict = "same" | "updates" | "contradicts" | "different";

/** `same`, `updates`, `contradicts`, or `different`. */
export function aiResolutionVerdict(resolution: AiResolution, factId: string): AiResolutionVerdict {
  for (const name of ["same", "updates", "contradicts"] as const) {
    if (resolution[name].includes(factId)) {
      return name;
    }
  }
  return "different";
}

/** What `catalogSelect` chose among the unloaded skills and tools: names inside the catalog it was given, and why. */
export const AiCatalogSelectionSchema = z
  .strictObject({
    ...resultShape,
    skills: z.array(z.string()).readonly().default(() => []),
    tools: z.array(z.strictObject({ server: z.string(), name: z.string() }).readonly()).readonly().default(() => []),
    reason: z.string().default(""),
  })
  .readonly();
export type AiCatalogSelection = z.infer<typeof AiCatalogSelectionSchema>;
