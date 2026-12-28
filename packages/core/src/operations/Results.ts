import { z } from "zod";

import { AiCallerSchema } from "../Caller";
import { AiUsageSchema } from "../generation/Result";

const resultShape = {
  usage: AiUsageSchema,
  address: z.string().min(1),
  caller: AiCallerSchema.nullable().default(null),
};

export const AiOperationResultSchema = z.strictObject(resultShape).readonly();
export type AiOperationResult = z.infer<typeof AiOperationResultSchema>;

export const AiTitleSchema = z.strictObject({ ...resultShape, text: z.string().min(1) }).readonly();
export type AiTitle = z.infer<typeof AiTitleSchema>;

const budgetShape = {
  targetTokens: z.number().int().min(1),
  tokens: z.number().int().min(0),
  overBudget: z.boolean(),
};

export const AiSummarySchema = z
  .strictObject({
    ...resultShape,
    text: z.string().min(1),
    covers: z.array(z.string()).readonly(),
    leftOut: z.string().default(""),
    ...budgetShape,
    keepMessages: z.array(z.string()).readonly(),
    skippedMessages: z.array(z.string()).readonly(),
    droppedKeepIds: z.array(z.string()).readonly().default(() => []),
    keptTokens: z.number().int().min(0),
    tokensBefore: z.number().int().min(0).nullable().optional(),
    tokensAfter: z.number().int().min(0).nullable().optional(),
  })
  .readonly();
export type AiSummary = z.infer<typeof AiSummarySchema>;

export const AiCommitSummarySchema = z.strictObject({ ...resultShape, text: z.string().min(1) }).readonly();
export type AiCommitSummary = z.infer<typeof AiCommitSummarySchema>;

export const AiFactSchema = z
  .strictObject({
    kind: z.string().min(1),
    text: z.string().min(1),
    fromMessages: z.array(z.string()).min(1).readonly(),
    tags: z
      .array(z.string())
      .readonly()
      .default(() => []),
  })
  .readonly();
export type AiFact = z.infer<typeof AiFactSchema>;

/** `memories` is absent when the call asked for the summary only. */
export const AiTurnSummarySchema = z
  .strictObject({ ...resultShape, text: z.string().min(1), ...budgetShape, memories: z.array(AiFactSchema).readonly().optional() })
  .readonly();
export type AiTurnSummary = z.infer<typeof AiTurnSummarySchema>;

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

export const AiDecisionSchema = z
  .strictObject({ ...resultShape, yes: z.boolean(), reason: z.string().default("") })
  .readonly();
export type AiDecision = z.infer<typeof AiDecisionSchema>;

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

export function aiResolutionVerdict(resolution: AiResolution, factId: string): AiResolutionVerdict {
  for (const name of ["same", "updates", "contradicts"] as const) {
    if (resolution[name].includes(factId)) {
      return name;
    }
  }
  return "different";
}

export const AiCatalogSelectionSchema = z
  .strictObject({
    ...resultShape,
    skills: z.array(z.string()).readonly().default(() => []),
    tools: z.array(z.strictObject({ server: z.string(), name: z.string() }).readonly()).readonly().default(() => []),
    reason: z.string().default(""),
  })
  .readonly();
export type AiCatalogSelection = z.infer<typeof AiCatalogSelectionSchema>;
