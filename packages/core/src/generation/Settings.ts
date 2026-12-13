/**
 * The knobs one call is made with, what the provider is told, one member per kind of generation.
 *
 * Settings are not the context. A context is the payload plus the settings it is sent with; the settings alone are what
 * a settings ladder pins, what an eval holds constant, and what a binding checks against its capabilities. They know
 * nothing about messages or tools.
 *
 * Eight kinds, one union discriminated by `kind`: text, image, audio, video, embedding, decision, rerank, extractions. Every member carries `modelId`
 * and its own knobs and nothing shared beyond that. A knob earns a field when at least two providers have it under some
 * name; a knob one vendor has stays inside its binding and is not reachable from a context.
 *
 * The model-free settings are sparse: a field left out (`undefined`) means "inherit", never a value.
 */

import { z } from "zod";

import { dropNulls, repr } from "../Base";
import { AiFileMedium, mediaTypeFor } from "../Media";

// ── text ───────────────────────────────────────────────────────────────────────

/**
 * Reasoning is an effort, not a budget, which is what current models take. A model declares which of these it honours
 * in `AiInputCapabilities.reasoning.supportedEfforts`; the scale is the union of what the providers we bind accept,
 * `xhigh` included because Claude Sonnet 5.5 takes it, and `minimal` because the OpenRouter model card has it.
 */
export const AiReasoningEffort = {
  Off: "off",
  Minimal: "minimal",
  Low: "low",
  Medium: "medium",
  High: "high",
  XHigh: "xhigh",
  Max: "max",
} as const;
export type AiReasoningEffort = (typeof AiReasoningEffort)[keyof typeof AiReasoningEffort];
export const AiReasoningEffortSchema = z.enum(AiReasoningEffort);

/** Every effort in declaration order, the scale an error message lists. */
export const AI_REASONING_EFFORTS: readonly AiReasoningEffort[] = Object.values(AiReasoningEffort);

/**
 * The model-card standard spells "no reasoning" `none`; ours is `off`. The one place the two meet: a file parser maps
 * the standard's value in with `aiReasoningEffortFromStandard` and out with `aiReasoningEffortToStandard`. Every other
 * effort is spelled the same on both sides.
 */
export const STANDARD_NO_REASONING = "none";

/** An effort from the standard's spelling; `undefined` when it is not one of ours (the parser keeps and warns). */
export function aiReasoningEffortFromStandard(value: string): AiReasoningEffort | undefined {
  const ours = value === STANDARD_NO_REASONING ? AiReasoningEffort.Off : value;
  return AI_REASONING_EFFORTS.find((effort) => effort === ours);
}

/** An effort in the standard's spelling. */
export function aiReasoningEffortToStandard(effort: AiReasoningEffort): string {
  return effort === AiReasoningEffort.Off ? STANDARD_NO_REASONING : effort;
}

/**
 * Which tool the model must call: any of those declared (`aiToolChoiceAny()`), or one by name (`aiToolChoiceNamed(...)`). Unset, the model
 * chooses whether to call one. A provider that cannot force a call ignores it, and says so in its binding.
 */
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

/** A choice that forces some tool call. */
export function aiToolChoiceAny(): AiToolChoice {
  return AiToolChoiceSchema.parse({ any: true });
}

/** A choice that forces the tool called `name`. */
export function aiToolChoiceNamed(name: string): AiToolChoice {
  return AiToolChoiceSchema.parse({ name });
}

const StopSequencesSchema = z.array(z.string()).refine((sequences) => sequences.every((sequence) => sequence.length > 0), {
  message: "stop_sequences may not contain an empty string",
});

/** The object behind `AiTextGenerationSettingsSchema`, kept bare so the resolved and selection types can extend it. */
export const AiTextGenerationSettingsObject = z
  .object({
    maxOutputTokens: z.number().int().gt(0).optional(),
    // The portable range, which every model bound today takes (Anthropic's and Bedrock's are 0 to 1).
    // A wider provider range, such as Ollama's 0 to 2, waits for a per-model ceiling in the capabilities.
    temperature: z.number().min(0).max(1).optional(),
    topP: z.number().min(0).max(1).optional(),
    stopSequences: StopSequencesSchema.optional(),
    responseFormat: z.record(z.string(), z.unknown()).optional(),
    reasoning: AiReasoningEffortSchema.optional(),
    reasoningBudgetTokens: z.number().int().gt(0).optional(),
    seed: z.number().int().optional(),
    // Force a tool call; the context must declare tools.
    toolChoice: AiToolChoiceSchema.optional(),
  })
  .strict();

/**
 * The knobs of a text generation, independent of any model: what a settings layer pins, what an eval holds constant,
 * and what an agent is configured with. Every one is optional (unset means "inherit"), and each is bounded as it is
 * set. Whether they add up to a call, and whether a model supports them, is checked when a model is bound
 * (`AiClient.bind`), which gives `AiResolvedTextSettings`.
 */
export const AiTextGenerationSettingsSchema = z.preprocess(dropNulls, AiTextGenerationSettingsObject).readonly();
export type AiTextGenerationSettings = z.infer<typeof AiTextGenerationSettingsSchema>;

/** The knob names of a text generation: what a selection's `knobs()` filters by. */
export const AI_TEXT_KNOBS: ReadonlySet<string> = new Set(Object.keys(AiTextGenerationSettingsObject.shape));

/**
 * Where a text call may go beyond the one model it names, the OpenRouter way: `models` are further cards tried after every
 * offering of the first, `provider` says which offerings may answer and in what order (names are the spec's, snake_case).
 * `require_parameters` turns every parameter a converter would drop into a refusal. Unset: the one model, its one link.
 */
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

/**
 * A conversation in, text out, for one model: the knobs plus the model and what a call needs. Every sampling knob is
 * optional and unsent unless set, because current models reject them outright; `reasoningBudgetTokens` exists only for
 * models that still take a budget.
 */
export const AiResolvedTextSettingsSchema = AiTextGenerationSettingsObject.extend({
  kind: z.literal("text").default("text"),
  modelId: z.string().min(1),
  // Required here: a call always has a ceiling.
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

// ── image ──────────────────────────────────────────────────────────────────────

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

/** The output media type of a generation: normalised through the media table, and of the medium asked for. */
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

/**
 * A prompt in, one or more images out. Geometry is a `size` or an `aspectRatio`, never both: providers take one or the
 * other and the binding converts.
 */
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

// ── audio ──────────────────────────────────────────────────────────────────────

/** Text to speak in, one audio file out. */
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

// ── video ──────────────────────────────────────────────────────────────────────

export const AiVideoResolution = { P720: "720p", P1080: "1080p" } as const;
export type AiVideoResolution = (typeof AiVideoResolution)[keyof typeof AiVideoResolution];
export const AiVideoResolutionSchema = z.enum(AiVideoResolution);

/**
 * A prompt in, a video out, after a job. `outputUri` is where a provider that writes to storage puts the result; the
 * file then comes back by reference rather than as bytes.
 */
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

// ── embedding ──────────────────────────────────────────────────────────────────

/**
 * What the vector is for. Some models embed a query and a document differently; one that does not distinguish refuses
 * the hint rather than ignoring it.
 */
export const AiEmbeddingPurpose = {
  Document: "document",
  Query: "query",
  Classification: "classification",
  Clustering: "clustering",
} as const;
export type AiEmbeddingPurpose = (typeof AiEmbeddingPurpose)[keyof typeof AiEmbeddingPurpose];
export const AiEmbeddingPurposeSchema = z.enum(AiEmbeddingPurpose);

/** The object behind `AiEmbeddingGenerationSettingsSchema`, kept bare so the resolved and selection types can extend it. */
export const AiEmbeddingGenerationSettingsObject = z
  .object({
    dimensions: z.number().int().gt(0).optional(),
    normalize: z.boolean().optional(),
    purpose: AiEmbeddingPurposeSchema.optional(),
  })
  .strict();

/**
 * The knobs of an embedding, independent of any model: every one optional, and bounded as it is set. Bound to a model
 * (`AiClient.bind`) they give `AiResolvedEmbeddingSettings`.
 */
export const AiEmbeddingGenerationSettingsSchema = z
  .preprocess(dropNulls, AiEmbeddingGenerationSettingsObject)
  .readonly();
export type AiEmbeddingGenerationSettings = z.infer<typeof AiEmbeddingGenerationSettingsSchema>;

/** The knob names of an embedding. */
export const AI_EMBEDDING_KNOBS: ReadonlySet<string> = new Set(Object.keys(AiEmbeddingGenerationSettingsObject.shape));

/** Inputs in, one vector per input out, for one model. */
export const AiResolvedEmbeddingSettingsSchema = AiEmbeddingGenerationSettingsObject.extend({
  kind: z.literal("embedding").default("embedding"),
  modelId: z.string().min(1),
})
  .strict()
  .readonly();
export type AiResolvedEmbeddingSettings = z.infer<typeof AiResolvedEmbeddingSettingsSchema>;

// ── decision, rerank, extractions ──────────────────────────────────────────────

/** The object behind `AiDecisionGenerationSettingsSchema`: questions about a state in, typed answers with a confidence out. */
export const AiDecisionGenerationSettingsObject = z
  .object({
    timeoutMs: z.number().int().gt(0).optional(),
  })
  .strict();

/** The knobs of a decision call, independent of any model: every one optional. */
export const AiDecisionGenerationSettingsSchema = z
  .preprocess(dropNulls, AiDecisionGenerationSettingsObject)
  .readonly();
export type AiDecisionGenerationSettings = z.infer<typeof AiDecisionGenerationSettingsSchema>;

/** The knob names of a decision call. */
export const AI_DECISION_KNOBS: ReadonlySet<string> = new Set(Object.keys(AiDecisionGenerationSettingsObject.shape));

/** questions about a state in, typed answers with a confidence out, for one model. */
export const AiResolvedDecisionSettingsSchema = AiDecisionGenerationSettingsObject.extend({
  kind: z.literal("decision").default("decision"),
  modelId: z.string().min(1),
})
  .strict()
  .readonly();
export type AiResolvedDecisionSettings = z.infer<typeof AiResolvedDecisionSettingsSchema>;

/** The object behind `AiRerankGenerationSettingsSchema`: a query and documents in, one score per document out. */
export const AiRerankGenerationSettingsObject = z
  .object({
    topN: z.number().int().gt(0).optional(),
  })
  .strict();

/** The knobs of a rerank call, independent of any model: every one optional. */
export const AiRerankGenerationSettingsSchema = z
  .preprocess(dropNulls, AiRerankGenerationSettingsObject)
  .readonly();
export type AiRerankGenerationSettings = z.infer<typeof AiRerankGenerationSettingsSchema>;

/** The knob names of a rerank call. */
export const AI_RERANK_KNOBS: ReadonlySet<string> = new Set(Object.keys(AiRerankGenerationSettingsObject.shape));

/** a query and documents in, one score per document out, for one model. */
export const AiResolvedRerankSettingsSchema = AiRerankGenerationSettingsObject.extend({
  kind: z.literal("rerank").default("rerank"),
  modelId: z.string().min(1),
})
  .strict()
  .readonly();
export type AiResolvedRerankSettings = z.infer<typeof AiResolvedRerankSettingsSchema>;

/** The object behind `AiExtractionsGenerationSettingsSchema`: a state and typed fields in, one typed value per field out. */
export const AiExtractionsGenerationSettingsObject = z
  .object({
    referenceDate: z.string().regex(/^d{4}-d{2}-d{2}$/, "a date such as 2026-01-31").optional(),
  })
  .strict();

/** The knobs of an extractions call, independent of any model: every one optional. */
export const AiExtractionsGenerationSettingsSchema = z
  .preprocess(dropNulls, AiExtractionsGenerationSettingsObject)
  .readonly();
export type AiExtractionsGenerationSettings = z.infer<typeof AiExtractionsGenerationSettingsSchema>;

/** The knob names of an extractions call. */
export const AI_EXTRACTIONS_KNOBS: ReadonlySet<string> = new Set(Object.keys(AiExtractionsGenerationSettingsObject.shape));

/** a state and typed fields in, one typed value per field out, for one model. */
export const AiResolvedExtractionsSettingsSchema = AiExtractionsGenerationSettingsObject.extend({
  kind: z.literal("extractions").default("extractions"),
  modelId: z.string().min(1),
})
  .strict()
  .readonly();
export type AiResolvedExtractionsSettings = z.infer<typeof AiResolvedExtractionsSettingsSchema>;

// ── the union ──────────────────────────────────────────────────────────────────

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
