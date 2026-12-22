
import { z } from "zod";

import { dropNulls, repr } from "../Base";
import { AiFileMedium, mediaTypeFor } from "../Media";
import { AI_REASONING_EFFORTS, AiReasoningEffort } from "../reasoning/Effort";
export { AI_REASONING_EFFORTS, AiReasoningEffort } from "../reasoning/Effort";


export const AiReasoningEffortSchema = z.enum(AiReasoningEffort);

export const STANDARD_NO_REASONING = "none";

export function aiReasoningEffortFromStandard(value: string): AiReasoningEffort | undefined {
  const ours = value === STANDARD_NO_REASONING ? AiReasoningEffort.Off : value;
  return AI_REASONING_EFFORTS.find((effort) => effort === ours);
}

export function aiReasoningEffortToStandard(effort: AiReasoningEffort): string {
  return effort === AiReasoningEffort.Off ? STANDARD_NO_REASONING : effort;
}

export const AiToolChoiceSchema = z
  .object({
    any: z.boolean().default(false),
    name: z.string().min(1).nullable().default(null),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.any === (value.name !== null)) {
      ctx.addIssue({ code: "custom", message: "a tool choice is any tool, or one named tool" });
    }
  })
  .readonly();
export type AiToolChoice = z.infer<typeof AiToolChoiceSchema>;

export function aiToolChoiceAny(): AiToolChoice {
  return AiToolChoiceSchema.parse({ any: true });
}

export function aiToolChoiceNamed(name: string): AiToolChoice {
  return AiToolChoiceSchema.parse({ name });
}

const StopSequencesSchema = z.array(z.string()).refine((sequences) => sequences.every((sequence) => sequence.length > 0), {
  message: "stop_sequences may not contain an empty string",
});

export const AiTextGenerationSettingsObject = z
  .object({
    maxOutputTokens: z.number().int().gt(0).optional(),
    useModelMaxOutput: z.boolean().optional(),
    maxOutputPercent: z.number().int().min(1).max(100).optional(),
    temperature: z.number().min(0).max(1).optional(),
    topP: z.number().min(0).max(1).optional(),
    stopSequences: StopSequencesSchema.optional(),
    responseFormat: z.record(z.string(), z.unknown()).optional(),
    reasoning: AiReasoningEffortSchema.optional(),
    reasoningBudgetTokens: z.number().int().gt(0).optional(),
    seed: z.number().int().optional(),
    toolChoice: AiToolChoiceSchema.optional(),
  })
  .strict();

export const AiTextGenerationSettingsSchema = z.preprocess(dropNulls, AiTextGenerationSettingsObject).readonly();
export type AiTextGenerationSettings = z.infer<typeof AiTextGenerationSettingsSchema>;

export const AI_TEXT_KNOBS: ReadonlySet<string> = new Set(Object.keys(AiTextGenerationSettingsObject.shape));

export const AiRouteSchema = z
  .object({
    models: z.array(z.string().min(1)).optional(),
    provider: z
      .object({
        only: z.array(z.string().min(1)).optional(),
        order: z.array(z.string().min(1)).optional(),
        ignore: z.array(z.string().min(1)).optional(),
        allow_fallbacks: z.boolean().optional(),
        require_parameters: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .readonly();
export type AiRoute = z.infer<typeof AiRouteSchema>;

export const AiResolvedTextSettingsSchema = AiTextGenerationSettingsObject.omit({ useModelMaxOutput: true, maxOutputPercent: true }).extend({
  kind: z.literal("text").default("text"),
  modelId: z.string().min(1),
  maxOutputTokens: z.number().int().gt(0),
  stopSequences: StopSequencesSchema.default([]),
  route: AiRouteSchema.optional(),
})
  .strict()
  .superRefine((value, ctx) => {
    if (value.reasoningBudgetTokens !== undefined) {
      if (value.reasoning === undefined || value.reasoning === AiReasoningEffort.Off) {
        ctx.addIssue({ code: "custom", message: "reasoning_budget_tokens needs reasoning to be on" });
      } else if (value.reasoningBudgetTokens >= value.maxOutputTokens) {
        ctx.addIssue({ code: "custom", message: "reasoning_budget_tokens must be smaller than max_output_tokens" });
      }
    }
  })
  .readonly();
export type AiResolvedTextSettings = z.infer<typeof AiResolvedTextSettingsSchema>;


const ASPECT_RATIO = /^[1-9]\d*:[1-9]\d*$/;
const URI = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;

export const AiImageQuality = { Low: "low", Medium: "medium", High: "high" } as const;
export type AiImageQuality = (typeof AiImageQuality)[keyof typeof AiImageQuality];
export const AiImageQualitySchema = z.enum(AiImageQuality);

export const AiImageSizeSchema = z
  .object({
    width: z.number().int().gt(0),
    height: z.number().int().gt(0),
  })
  .strict()
  .readonly();
export type AiImageSize = z.infer<typeof AiImageSizeSchema>;

function outputMediaType(medium: AiFileMedium): z.ZodType<string, string> {
  return z.string().transform((value, ctx) => {
    let row: { readonly medium: AiFileMedium; readonly mediaType: string };
    try {
      row = mediaTypeFor(value);
    } catch (error) {
      ctx.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error) });
      return z.NEVER;
    }
    if (row.medium !== medium) {
      ctx.addIssue({ code: "custom", message: `output_media_type ${repr(value)} is not ${medium}` });
      return z.NEVER;
    }
    return row.mediaType;
  });
}

export const AiImageGenerationSettingsSchema = z
  .object({
    kind: z.literal("image").default("image"),
    modelId: z.string().min(1),
    count: z.number().int().min(1).max(10).default(1),
    size: AiImageSizeSchema.optional(),
    aspectRatio: z.string().optional(),
    quality: AiImageQualitySchema.optional(),
    outputMediaType: outputMediaType(AiFileMedium.Image).default("image/png"),
    seed: z.number().int().optional(),
    negativePrompt: z.string().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.size !== undefined && value.aspectRatio !== undefined) {
      ctx.addIssue({ code: "custom", message: "give a size or an aspect_ratio, not both" });
    }
    if (value.aspectRatio !== undefined && !ASPECT_RATIO.test(value.aspectRatio)) {
      ctx.addIssue({ code: "custom", message: `aspect_ratio ${repr(value.aspectRatio)} must look like 16:9` });
    }
  })
  .readonly();
export type AiImageGenerationSettings = z.infer<typeof AiImageGenerationSettingsSchema>;


export const AiAudioGenerationSettingsSchema = z
  .object({
    kind: z.literal("audio").default("audio"),
    modelId: z.string().min(1),
    voice: z.string().min(1),
    outputMediaType: outputMediaType(AiFileMedium.Audio).default("audio/mpeg"),
    speed: z.number().gt(0).max(4).optional(),
  })
  .strict()
  .readonly();
export type AiAudioGenerationSettings = z.infer<typeof AiAudioGenerationSettingsSchema>;


export const AiVideoResolution = { P720: "720p", P1080: "1080p" } as const;
export type AiVideoResolution = (typeof AiVideoResolution)[keyof typeof AiVideoResolution];
export const AiVideoResolutionSchema = z.enum(AiVideoResolution);

export const AiVideoGenerationSettingsSchema = z
  .object({
    kind: z.literal("video").default("video"),
    modelId: z.string().min(1),
    durationSeconds: z.number().int().gt(0),
    aspectRatio: z.string().optional(),
    resolution: AiVideoResolutionSchema.optional(),
    count: z.number().int().min(1).max(4).default(1),
    seed: z.number().int().optional(),
    negativePrompt: z.string().optional(),
    outputUri: z.string().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.aspectRatio !== undefined && !ASPECT_RATIO.test(value.aspectRatio)) {
      ctx.addIssue({ code: "custom", message: `aspect_ratio ${repr(value.aspectRatio)} must look like 16:9` });
    }
    if (value.outputUri !== undefined && !URI.test(value.outputUri)) {
      ctx.addIssue({ code: "custom", message: `output_uri ${repr(value.outputUri)} needs a scheme, such as s3://` });
    }
  })
  .readonly();
export type AiVideoGenerationSettings = z.infer<typeof AiVideoGenerationSettingsSchema>;


export const AiEmbeddingPurpose = {
  Document: "document",
  Query: "query",
  Classification: "classification",
  Clustering: "clustering",
} as const;
export type AiEmbeddingPurpose = (typeof AiEmbeddingPurpose)[keyof typeof AiEmbeddingPurpose];
export const AiEmbeddingPurposeSchema = z.enum(AiEmbeddingPurpose);

export const AiEmbeddingGenerationSettingsObject = z
  .object({
    dimensions: z.number().int().gt(0).optional(),
    normalize: z.boolean().optional(),
    purpose: AiEmbeddingPurposeSchema.optional(),
  })
  .strict();

export const AiEmbeddingGenerationSettingsSchema = z
  .preprocess(dropNulls, AiEmbeddingGenerationSettingsObject)
  .readonly();
export type AiEmbeddingGenerationSettings = z.infer<typeof AiEmbeddingGenerationSettingsSchema>;

export const AI_EMBEDDING_KNOBS: ReadonlySet<string> = new Set(Object.keys(AiEmbeddingGenerationSettingsObject.shape));

export const AiResolvedEmbeddingSettingsSchema = AiEmbeddingGenerationSettingsObject.extend({
  kind: z.literal("embedding").default("embedding"),
  modelId: z.string().min(1),
})
  .strict()
  .readonly();
export type AiResolvedEmbeddingSettings = z.infer<typeof AiResolvedEmbeddingSettingsSchema>;


export const AiDecisionGenerationSettingsObject = z
  .object({
    timeoutMs: z.number().int().gt(0).optional(),
  })
  .strict();

export const AiDecisionGenerationSettingsSchema = z
  .preprocess(dropNulls, AiDecisionGenerationSettingsObject)
  .readonly();
export type AiDecisionGenerationSettings = z.infer<typeof AiDecisionGenerationSettingsSchema>;

export const AI_DECISION_KNOBS: ReadonlySet<string> = new Set(Object.keys(AiDecisionGenerationSettingsObject.shape));

export const AiResolvedDecisionSettingsSchema = AiDecisionGenerationSettingsObject.extend({
  kind: z.literal("decision").default("decision"),
  modelId: z.string().min(1),
})
  .strict()
  .readonly();
export type AiResolvedDecisionSettings = z.infer<typeof AiResolvedDecisionSettingsSchema>;

export const AiRerankGenerationSettingsObject = z
  .object({
    topN: z.number().int().gt(0).optional(),
  })
  .strict();

export const AiRerankGenerationSettingsSchema = z
  .preprocess(dropNulls, AiRerankGenerationSettingsObject)
  .readonly();
export type AiRerankGenerationSettings = z.infer<typeof AiRerankGenerationSettingsSchema>;

export const AI_RERANK_KNOBS: ReadonlySet<string> = new Set(Object.keys(AiRerankGenerationSettingsObject.shape));

export const AiResolvedRerankSettingsSchema = AiRerankGenerationSettingsObject.extend({
  kind: z.literal("rerank").default("rerank"),
  modelId: z.string().min(1),
})
  .strict()
  .readonly();
export type AiResolvedRerankSettings = z.infer<typeof AiResolvedRerankSettingsSchema>;

export const AiExtractionsGenerationSettingsObject = z
  .object({
    referenceDate: z.string().regex(/^d{4}-d{2}-d{2}$/, "a date such as 2026-01-31").optional(),
  })
  .strict();

export const AiExtractionsGenerationSettingsSchema = z
  .preprocess(dropNulls, AiExtractionsGenerationSettingsObject)
  .readonly();
export type AiExtractionsGenerationSettings = z.infer<typeof AiExtractionsGenerationSettingsSchema>;

export const AI_EXTRACTIONS_KNOBS: ReadonlySet<string> = new Set(Object.keys(AiExtractionsGenerationSettingsObject.shape));

export const AiResolvedExtractionsSettingsSchema = AiExtractionsGenerationSettingsObject.extend({
  kind: z.literal("extractions").default("extractions"),
  modelId: z.string().min(1),
})
  .strict()
  .readonly();
export type AiResolvedExtractionsSettings = z.infer<typeof AiResolvedExtractionsSettingsSchema>;


export const AiGenerationSettingsSchema = z.discriminatedUnion("kind", [
  AiResolvedTextSettingsSchema,
  AiImageGenerationSettingsSchema,
  AiAudioGenerationSettingsSchema,
  AiVideoGenerationSettingsSchema,
  AiResolvedEmbeddingSettingsSchema,
  AiResolvedDecisionSettingsSchema,
  AiResolvedRerankSettingsSchema,
  AiResolvedExtractionsSettingsSchema,
]);
export type AiGenerationSettings = z.infer<typeof AiGenerationSettingsSchema>;

export type AiNonTextGenerationSettings =
  | AiImageGenerationSettings
  | AiAudioGenerationSettings
  | AiVideoGenerationSettings;
