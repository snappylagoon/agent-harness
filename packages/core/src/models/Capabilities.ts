
import { z } from "zod";

import { OUTPUT_KINDS } from "../ai/Kinds";
import { AiReasoningEffort, AiReasoningEffortSchema } from "../generation/Settings";
import { AiFileMedium, mediaTypeFor } from "../Media";


function outputKind<const K extends string>(kind: K): K {
  if (!OUTPUT_KINDS.includes(kind)) throw new Error(`output kind ${kind} is not the settings_kind of a row of the kinds table`);
  return kind;
}

export const AiOutputModality = {
  Text: outputKind("text"),
  Image: outputKind("image"),
  Audio: outputKind("audio"),
  Video: outputKind("video"),
  Embeddings: outputKind("embeddings"),
  Decisions: outputKind("decisions"),
  Rerank: outputKind("rerank"),
} as const;
export type AiOutputModality = (typeof AiOutputModality)[keyof typeof AiOutputModality];
export const AiOutputModalitySchema = z.enum(AiOutputModality);

export const AI_INPUT_MODALITIES: readonly AiFileMedium[] = Object.values(AiFileMedium);
export const AI_OUTPUT_MODALITIES: readonly AiOutputModality[] = Object.values(AiOutputModality);

export function isInputModality(value: string): value is AiFileMedium {
  return (AI_INPUT_MODALITIES as readonly string[]).includes(value);
}

export function isOutputModality(value: string): value is AiOutputModality {
  return (AI_OUTPUT_MODALITIES as readonly string[]).includes(value);
}

export function partitionModalities<T extends string>(
  values: Iterable<string>,
  known: (value: string) => value is T,
): { readonly known: ReadonlySet<T>; readonly unknown: readonly string[] } {
  const recognised = new Set<T>();
  const unknown: string[] = [];
  for (const value of values) {
    if (known(value)) {
      recognised.add(value);
    } else {
      unknown.push(value);
    }
  }
  return { known: recognised, unknown };
}

const AiFileMediumSetSchema = z.set(z.enum(AiFileMedium));


export const AiParameter = {
  Temperature: "temperature",
  TopP: "top_p",
  TopK: "top_k",
  MinP: "min_p",
  TopA: "top_a",
  FrequencyPenalty: "frequency_penalty",
  PresencePenalty: "presence_penalty",
  RepetitionPenalty: "repetition_penalty",
  MaxTokens: "max_tokens",
  MaxCompletionTokens: "max_completion_tokens",
  LogitBias: "logit_bias",
  Logprobs: "logprobs",
  TopLogprobs: "top_logprobs",
  Prediction: "prediction",
  Seed: "seed",
  ResponseFormat: "response_format",
  StructuredOutputs: "structured_outputs",
  StrictToolSchemas: "strict_tool_schemas",
  Stop: "stop",
  Tools: "tools",
  ToolChoice: "tool_choice",
  ParallelToolCalls: "parallel_tool_calls",
  IncludeReasoning: "include_reasoning",
  Reasoning: "reasoning",
  ReasoningEffort: "reasoning_effort",
  WebSearchOptions: "web_search_options",
  Verbosity: "verbosity",
} as const;
export type AiParameter = (typeof AiParameter)[keyof typeof AiParameter];
export const AiParameterSchema = z.enum(AiParameter);

const AiParameterSetSchema = z.set(AiParameterSchema);


function canonicalMediaType(value: string): string {
  try {
    return mediaTypeFor(value).mediaType;
  } catch {
    return (value.split(";", 1)[0] ?? "").trim().toLowerCase();
  }
}

const FormatsSchema = z
  .array(z.string().min(1).transform(canonicalMediaType))
  .min(1)
  .readonly();
const PositiveInt = z.number().int().gt(0);

export const AiImageLimitsSchema = z
  .strictObject({
    formats: FormatsSchema.optional(),
    maxBytes: PositiveInt.optional(),
    maxItems: PositiveInt.optional(),
  })
  .readonly();
export type AiImageLimits = z.infer<typeof AiImageLimitsSchema>;

export const AiFileLimitsSchema = z
  .strictObject({
    formats: FormatsSchema.optional(),
    maxBytes: PositiveInt.optional(),
    maxItems: PositiveInt.optional(),
    maxPages: PositiveInt.optional(),
  })
  .readonly();
export type AiFileLimits = z.infer<typeof AiFileLimitsSchema>;

export const AiTimedLimitsSchema = z
  .strictObject({
    formats: FormatsSchema.optional(),
    maxBytes: PositiveInt.optional(),
    maxSeconds: z.number().gt(0).optional(),
  })
  .readonly();
export type AiTimedLimits = z.infer<typeof AiTimedLimitsSchema>;

export const AiTextLimitsSchema = z
  .strictObject({
    maxChars: PositiveInt.optional(),
  })
  .readonly();
export type AiTextLimits = z.infer<typeof AiTextLimitsSchema>;

export type AiMediaLimits = AiImageLimits | AiFileLimits | AiTimedLimits;

export const AiModalityLimitsSchema = z
  .strictObject({
    text: AiTextLimitsSchema.optional(),
    image: AiImageLimitsSchema.optional(),
    file: AiFileLimitsSchema.optional(),
    audio: AiTimedLimitsSchema.optional(),
    video: AiTimedLimitsSchema.optional(),
  })
  .readonly();
export type AiModalityLimits = z.infer<typeof AiModalityLimitsSchema>;
export type AiLimitedMedium = keyof AiModalityLimits;


const AiReasoningEffortSetSchema = z.set(AiReasoningEffortSchema);

export const AiPartialReasoningCapabilitiesSchema = z
  .strictObject({
    mandatory: z.boolean().optional(),
    defaultEnabled: z.boolean().optional(),
    supportedEfforts: AiReasoningEffortSetSchema.optional(),
    defaultEffort: AiReasoningEffortSchema.optional(),
    supportsMaxTokens: z.boolean().optional(),
  })
  .readonly();
export type AiPartialReasoningCapabilities = z.infer<typeof AiPartialReasoningCapabilitiesSchema>;

export const AiReasoningCapabilitiesSchema = z
  .strictObject({
    mandatory: z.boolean().default(false),
    defaultEnabled: z.boolean().default(false),
    supportedEfforts: AiReasoningEffortSetSchema.default(() => new Set<AiReasoningEffort>()),
    defaultEffort: AiReasoningEffortSchema.optional(),
    supportsMaxTokens: z.boolean().default(false),
  })
  .superRefine((value, ctx) => {
    const efforts = value.supportedEfforts;
    if (value.mandatory && efforts.size === 0) {
      ctx.addIssue({ code: "custom", message: "mandatory reasoning declares its supported efforts" });
    }
    if (efforts.size > 0 && efforts.has(AiReasoningEffort.Off) === value.mandatory) {
      ctx.addIssue({
        code: "custom",
        message: "supported efforts include 'off' exactly when reasoning is not mandatory",
      });
    }
    if (value.defaultEffort !== undefined && !efforts.has(value.defaultEffort)) {
      ctx.addIssue({ code: "custom", message: `default effort '${value.defaultEffort}' is not a supported effort` });
    }
  })
  .readonly();
export type AiReasoningCapabilities = z.infer<typeof AiReasoningCapabilitiesSchema>;

export function reasoningFromEfforts(
  efforts: Iterable<AiReasoningEffort>,
  budget = false,
): AiPartialReasoningCapabilities {
  const supported = new Set<AiReasoningEffort>(efforts);
  if (supported.size === 0) {
    return { supportsMaxTokens: budget };
  }
  return { mandatory: !supported.has(AiReasoningEffort.Off), supportedEfforts: supported, supportsMaxTokens: budget };
}


export const AiPartialInputCapabilitiesObject = z
  .object({
    modalities: AiFileMediumSetSchema.optional(),
    limits: AiModalityLimitsSchema.optional(),
    maxTokens: z.number().int().gt(0).optional(),
    inputsPerCall: z.number().int().gt(0).optional(),
    mixedInputs: z.boolean().optional(),
    parameters: AiParameterSetSchema.optional(),
    reasoning: AiPartialReasoningCapabilitiesSchema.optional(),
    cachePoints: z.boolean().optional(),
    cacheAfterToolResults: z.boolean().optional(),
    cacheMinTokens: z.number().int().gt(0).optional(),
    cachePointsMax: z.number().int().gt(0).optional(),
    cacheTtl1h: z.boolean().optional(),
    cachePrefixPointsDefault: z.boolean().optional(),
    reasoningReplay: z.boolean().optional(),
    purposes: z.boolean().optional(),
  })
  .strict();

export const AiPartialInputCapabilitiesSchema = AiPartialInputCapabilitiesObject.readonly();
export type AiPartialInputCapabilities = z.infer<typeof AiPartialInputCapabilitiesSchema>;

export const AiInputCapabilitiesSchema = AiPartialInputCapabilitiesObject.extend({
  modalities: AiFileMediumSetSchema.min(1),
  limits: AiModalityLimitsSchema.default(() => AiModalityLimitsSchema.parse({})),
  maxTokens: z.number().int().gt(0),
  maxPromptTokens: z.number().int().gt(0).optional(),
  inputsPerCall: z.number().int().gt(0).default(1),
  mixedInputs: z.boolean().default(false),
  parameters: AiParameterSetSchema.default(() => new Set<AiParameter>()),
  reasoning: AiReasoningCapabilitiesSchema.default(() => AiReasoningCapabilitiesSchema.parse({})),
  cachePoints: z.boolean().default(false),
  cacheAfterToolResults: z.boolean().default(true),
  reasoningReplay: z.boolean().default(true),
  purposes: z.boolean().default(false),
})
  .strict()
  .readonly();
export type AiInputCapabilities = z.infer<typeof AiInputCapabilitiesSchema>;


const AiDimensionSetSchema = z.set(z.number().int());

export const AiPartialOutputCapabilitiesObject = z
  .object({
    modalities: z.set(AiOutputModalitySchema).optional(),
    maxTokens: z.number().int().gt(0).optional(),
    streaming: z.boolean().optional(),
    dimensions: AiDimensionSetSchema.optional(),
    normalize: z.boolean().optional(),
  })
  .strict();

export const AiPartialOutputCapabilitiesSchema = AiPartialOutputCapabilitiesObject.readonly();
export type AiPartialOutputCapabilities = z.infer<typeof AiPartialOutputCapabilitiesSchema>;

export const AiOutputCapabilitiesSchema = AiPartialOutputCapabilitiesObject.extend({
  modalities: z.set(AiOutputModalitySchema).min(1),
  maxTokens: z.number().int().gt(0).optional(),
  streaming: z.boolean().default(false),
  dimensions: AiDimensionSetSchema.default(() => new Set<number>()),
  normalize: z.boolean().default(false),
})
  .strict()
  .superRefine((value, ctx) => {
    if (value.modalities.has(AiOutputModality.Text) && value.maxTokens === undefined) {
      ctx.addIssue({ code: "custom", message: "a model that produces text declares max_tokens" });
    }
    if (value.modalities.has(AiOutputModality.Embeddings) !== value.dimensions.size > 0) {
      ctx.addIssue({ code: "custom", message: "dimensions are declared exactly when the model produces embeddings" });
    }
    if (value.normalize && !value.modalities.has(AiOutputModality.Embeddings)) {
      ctx.addIssue({ code: "custom", message: "normalize is an embedding switch" });
    }
  })
  .readonly();
export type AiOutputCapabilities = z.infer<typeof AiOutputCapabilitiesSchema>;


export const AiPartialModelCapabilitiesObject = z
  .object({
    input: AiPartialInputCapabilitiesSchema.default({}),
    output: AiPartialOutputCapabilitiesSchema.default({}),
  })
  .strict();

export const AiPartialModelCapabilitiesSchema = AiPartialModelCapabilitiesObject.readonly();
export type AiPartialModelCapabilities = z.infer<typeof AiPartialModelCapabilitiesSchema>;

export const AiModelCapabilitiesSchema = AiPartialModelCapabilitiesObject.extend({
  input: AiInputCapabilitiesSchema,
  output: AiOutputCapabilitiesSchema,
})
  .strict()
  .readonly();
export type AiModelCapabilities = z.infer<typeof AiModelCapabilitiesSchema>;


export function produces(capabilities: AiModelCapabilities, modality: AiOutputModality): boolean {
  return capabilities.output.modalities.has(modality);
}

export function accepts(capabilities: AiModelCapabilities, medium: AiFileMedium): boolean {
  return capabilities.input.modalities.has(medium);
}

export function supports(capabilities: AiModelCapabilities, parameter: AiParameter): boolean {
  return capabilities.input.parameters.has(parameter);
}

export function supportsTools(capabilities: AiModelCapabilities): boolean {
  return supports(capabilities, AiParameter.Tools);
}

export function supportsStructuredOutput(capabilities: AiModelCapabilities): boolean {
  return supports(capabilities, AiParameter.StructuredOutputs) || supports(capabilities, AiParameter.ResponseFormat);
}

export function reasons(capabilities: AiModelCapabilities): boolean {
  return capabilities.input.reasoning.supportedEfforts.size > 0;
}

export function textLimits(capabilities: AiModelCapabilities): {
  readonly maxContextLength: number;
  readonly maxChars?: number;
} {
  const maxChars = capabilities.input.limits.text?.maxChars;
  return maxChars === undefined
    ? { maxContextLength: capabilities.input.maxTokens }
    : { maxContextLength: capabilities.input.maxTokens, maxChars };
}

export function mediaLimits(capabilities: AiModelCapabilities, medium: AiFileMedium): AiMediaLimits | undefined {
  return medium === AiFileMedium.Text ? undefined : capabilities.input.limits[medium];
}

export function mediaLimitViolation(
  limits: AiMediaLimits | undefined,
  file: { readonly mediaType: string; readonly bytes: number | null },
): string | null {
  if (limits === undefined) {
    return null;
  }
  if (limits.formats !== undefined && !limits.formats.includes(file.mediaType)) {
    return `format ${file.mediaType} (one of: ${limits.formats.join(", ")})`;
  }
  if (limits.maxBytes !== undefined && file.bytes !== null && file.bytes > limits.maxBytes) {
    return `${file.bytes} bytes (at most ${limits.maxBytes})`;
  }
  return null;
}

export function maxItems(limits: AiMediaLimits | undefined): number | undefined {
  return limits !== undefined && "maxItems" in limits ? limits.maxItems : undefined;
}

export function dimensionsDescriptor(
  output: AiOutputCapabilities,
  defaultValue?: number,
): { readonly type: "enum"; readonly values: readonly number[]; readonly default?: number } {
  const values = [...output.dimensions].sort((a, b) => a - b);
  return defaultValue === undefined ? { type: "enum", values } : { type: "enum", values, default: defaultValue };
}


const TEXT: ReadonlySet<AiFileMedium> = new Set<AiFileMedium>([AiFileMedium.Text]);

function withText(extra: Iterable<AiFileMedium>): Set<AiFileMedium> {
  return new Set<AiFileMedium>([...TEXT, ...extra]);
}

export type TextOutOptions = {
  readonly contextTokens: number;
  readonly outputTokens: number;
  readonly tools?: boolean;
  readonly streaming?: boolean;
  readonly structured?: boolean;
  readonly reasoning?: AiPartialReasoningCapabilities;
  readonly reasoningReplay?: boolean;
  readonly sampling?: boolean;
  readonly parameters?: Iterable<AiParameter>;
  readonly limits?: AiModalityLimits;
  readonly cachePoints?: boolean;
  readonly cacheAfterToolResults?: boolean;
  readonly cacheMinTokens?: number;
  readonly cachePointsMax?: number;
  readonly cacheTtl1h?: boolean;
  readonly cachePrefixPointsDefault?: boolean;
};

export type MultimodalTextOutOptions = TextOutOptions & { readonly modalities: Iterable<AiFileMedium> };

export function textParameterSet(
  options: Pick<TextOutOptions, "tools" | "sampling" | "structured" | "parameters">,
  reasoning: AiPartialReasoningCapabilities,
): Set<AiParameter> {
  const parameters = new Set<AiParameter>([AiParameter.MaxTokens, AiParameter.Stop]);
  if (options.tools ?? true) {
    parameters.add(AiParameter.Tools);
    parameters.add(AiParameter.ToolChoice);
  }
  if (options.sampling ?? true) {
    parameters.add(AiParameter.Temperature);
    parameters.add(AiParameter.TopP);
  }
  if (options.structured ?? false) {
    parameters.add(AiParameter.StructuredOutputs);
    parameters.add(AiParameter.ResponseFormat);
  }
  if ((reasoning.supportedEfforts?.size ?? 0) > 0) {
    parameters.add(AiParameter.Reasoning);
  }
  for (const extra of options.parameters ?? []) {
    parameters.add(extra);
  }
  return parameters;
}

export function multimodalInTextOut(options: MultimodalTextOutOptions): AiModelCapabilities {
  const reasoning = options.reasoning ?? {};
  return AiModelCapabilitiesSchema.parse({
    input: {
      modalities: withText(options.modalities),
      limits: options.limits ?? {},
      maxTokens: options.contextTokens,
      parameters: textParameterSet(options, reasoning),
      reasoning,
      cachePoints: options.cachePoints ?? false,
      cacheAfterToolResults: options.cacheAfterToolResults ?? true,
      cacheMinTokens: options.cacheMinTokens,
      cachePointsMax: options.cachePointsMax,
      cacheTtl1h: options.cacheTtl1h,
      cachePrefixPointsDefault: options.cachePrefixPointsDefault,
      reasoningReplay: options.reasoningReplay ?? true,
    },
    output: {
      modalities: new Set<AiOutputModality>([AiOutputModality.Text]),
      maxTokens: options.outputTokens,
      streaming: options.streaming ?? true,
    },
  });
}

export function textInTextOut(options: TextOutOptions): AiModelCapabilities {
  return multimodalInTextOut({ ...options, modalities: [] });
}

export type EmbeddingOutOptions = {
  readonly inputTokens: number;
  readonly dimensions: Iterable<number>;
  readonly normalize?: boolean;
  readonly purposes?: boolean;
  readonly inputsPerCall?: number;
  readonly mixedInputs?: boolean;
  readonly limits?: AiModalityLimits;
};

export function multimodalInEmbeddingOut(
  options: EmbeddingOutOptions & { readonly modalities: Iterable<AiFileMedium> },
): AiModelCapabilities {
  return AiModelCapabilitiesSchema.parse({
    input: {
      modalities: withText(options.modalities),
      limits: options.limits ?? {},
      maxTokens: options.inputTokens,
      inputsPerCall: options.inputsPerCall ?? 1,
      mixedInputs: options.mixedInputs ?? false,
      purposes: options.purposes ?? false,
    },
    output: {
      modalities: new Set<AiOutputModality>([AiOutputModality.Embeddings]),
      dimensions: new Set(options.dimensions),
      normalize: options.normalize ?? false,
    },
  });
}

export function textInEmbeddingOut(options: EmbeddingOutOptions): AiModelCapabilities {
  return multimodalInEmbeddingOut({ ...options, modalities: [] });
}

export function textInMediaOut(options: {
  readonly modality: AiOutputModality;
  readonly contextTokens: number;
}): AiModelCapabilities {
  if (options.modality === AiOutputModality.Text || options.modality === AiOutputModality.Embeddings) {
    throw new Error("text_in_media_out is for image, audio, video, decisions or rerank; use the text or embedding presets");
  }
  return AiModelCapabilitiesSchema.parse({
    input: { modalities: new Set(TEXT), maxTokens: options.contextTokens },
    output: { modalities: new Set<AiOutputModality>([options.modality]) },
  });
}
