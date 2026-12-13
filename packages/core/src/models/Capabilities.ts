/**
 * What a model accepts and what it produces: one shape for every model, and the presets.
 *
 * The vocabulary is the OpenRouter model card's (docs/specs/research/openrouter-model-card.md), in camelCase. A model is
 * described by two sides. `input` is the modalities it takes (`text`, `image`, `file`, `audio`, `video`), the limits of
 * each, and the request parameters and reasoning it honours; `output` is the modalities it generates: text, image,
 * audio, video or embeddings. A text model and an embedding model are the same type with different sides, so a
 * catalogue row, a gate and a binding all read one thing. The presets at the bottom are the common combinations spelled
 * once.
 *
 * One source of truth per fact. `input.parameters` is the set of request parameters the model takes; whether it takes
 * tools, temperature, top_p or structured output is read from it (`supports`, `supportsTools`, ...), never stored
 * twice. `input.maxTokens` is the context window and is also the text modality's `maxContextLength`
 * (`textLimits`); `limits` holds the other modalities' limits only. `input.reasoning.supportedEfforts` is the efforts
 * honoured, and its `off` is present exactly when reasoning is not `mandatory`.
 *
 * Each side is declared once, as a partial parent whose every field is optional, so a provider can override one value
 * and inherit the rest. The strict class is a child that only tightens: required fields, real defaults, and the
 * validators. A strict value is therefore also a valid partial one. Add a field to the parent and tighten it in the
 * child in the same change; `ModelsCatalogue.test.ts` fails on a parent field its child does not redeclare.
 *
 * Open enum, closed here: the model-card standard lets a value be added without notice. The parser of a catalogue file
 * keeps and warns about a value it does not know (`partitionModalities` does the splitting); core keeps the enums
 * closed, so a new modality is one entry in `AiFileMedium` (Media.ts) or `AiOutputModality`, and, when it has limits,
 * one in `AiModalityLimitsSchema`.
 *
 * The Python `frozenset` fields are `ReadonlySet` here (`z.set`), because membership and narrowing are the point.
 */

import { z } from "zod";

import { OUTPUT_KINDS } from "../ai/Kinds";
import { AiReasoningEffort, AiReasoningEffortSchema } from "../generation/Settings";
import { AiFileMedium, mediaTypeFor } from "../Media";

// ── modalities ─────────────────────────────────────────────────────────────────

/** A model-card output kind: a `settings_kind` of the kinds table (`ai/Kinds.ts`), which is the set's one home. */
function outputKind<const K extends string>(kind: K): K {
  if (!OUTPUT_KINDS.includes(kind)) throw new Error(`output kind ${kind} is not the settings_kind of a row of the kinds table`);
  return kind;
}

/** What a model can generate. One model may produce several; an embedding model produces one. The values are the table's `settings_kind`s. */
export const AiOutputModality = {
  Text: outputKind("text"),
  Image: outputKind("image"),
  Audio: outputKind("audio"),
  Video: outputKind("video"),
  Embeddings: outputKind("embeddings"),
  /** Typed answers with a confidence to questions about a state: what serves `/systemone`. */
  Decisions: outputKind("decisions"),
  /** One relevance score per document for a query. */
  Rerank: outputKind("rerank"),
} as const;
export type AiOutputModality = (typeof AiOutputModality)[keyof typeof AiOutputModality];
export const AiOutputModalitySchema = z.enum(AiOutputModality);

/** Every input modality (`AiFileMedium`) in declaration order. */
export const AI_INPUT_MODALITIES: readonly AiFileMedium[] = Object.values(AiFileMedium);
/** Every output modality in declaration order. */
export const AI_OUTPUT_MODALITIES: readonly AiOutputModality[] = Object.values(AiOutputModality);

/** Whether `value` is an input modality we know. */
export function isInputModality(value: string): value is AiFileMedium {
  return (AI_INPUT_MODALITIES as readonly string[]).includes(value);
}

/** Whether `value` is an output modality we know. */
export function isOutputModality(value: string): value is AiOutputModality {
  return (AI_OUTPUT_MODALITIES as readonly string[]).includes(value);
}

/**
 * Split spellings into the ones `known` accepts and the rest. A catalogue file parser keeps the unknown ones and warns
 * about them (the open enum); core never sees them.
 */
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

// ── parameters ─────────────────────────────────────────────────────────────────

/** The standard's `Parameter` enum: the request parameters a model may take. Wire values are snake_case. */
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

// ── modality limits ────────────────────────────────────────────────────────────

/** A media type as a limit spells it: canonical through the media table when it is in it, else lower-cased. */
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

/** Standard: `supported_inputs.formats`, `max_content_size_bytes`, `max_items`. */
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

/** Audio and video: no item count, a duration instead. */
export const AiTimedLimitsSchema = z
  .strictObject({
    formats: FormatsSchema.optional(),
    maxBytes: PositiveInt.optional(),
    maxSeconds: z.number().gt(0).optional(),
  })
  .readonly();
export type AiTimedLimits = z.infer<typeof AiTimedLimitsSchema>;

/**
 * The text modality's limit beyond the context window: the standard's `supported_inputs.max_prompt_length` with unit
 * `character`, the most characters one text may have. The token window stays `AiInputCapabilities.maxTokens` (the
 * standard's `max_context_length`); it is kept in one place (`textLimits`).
 */
export const AiTextLimitsSchema = z
  .strictObject({
    maxChars: PositiveInt.optional(),
  })
  .readonly();
export type AiTextLimits = z.infer<typeof AiTextLimitsSchema>;

/** Every limit a non-text modality may have. Everything optional: unset means unchecked. */
export type AiMediaLimits = AiImageLimits | AiFileLimits | AiTimedLimits;

/**
 * Limits per input modality, all optional. Text carries only the character limit (`maxChars`); its token limit, the
 * context length, is `AiInputCapabilities.maxTokens` (`textLimits`), kept in one place.
 */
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
/** The modalities that carry limits beyond text. */
export type AiLimitedMedium = keyof AiModalityLimits;

// ── reasoning ──────────────────────────────────────────────────────────────────

const AiReasoningEffortSetSchema = z.set(AiReasoningEffortSchema);

/** The standard's `reasoning` object, every field optional: unset means "inherit". */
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

/**
 * What a model does with reasoning. `supportedEfforts` is empty for a model that does not reason. `mandatory` means it
 * cannot stop: `off` is then absent from the efforts, and present otherwise (Claude Sonnet 5.5 is mandatory, a binary
 * thinker is not). `supportsMaxTokens` is a thinking budget in tokens (`reasoningBudgetTokens`).
 */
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

/**
 * The reasoning of a model that declares the efforts it honours the way the code did before the standard's object:
 * `off` among them when it can stop, `budget` when it takes a token budget. An empty set is a model that does not reason.
 */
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

// ── input ──────────────────────────────────────────────────────────────────────

/** The object behind `AiPartialInputCapabilitiesSchema`, kept bare so it can be extended. */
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
    // What the provider documents for explicit cache points; unset is "not known", and nothing is built on an unknown.
    cacheMinTokens: z.number().int().gt(0).optional(),
    cachePointsMax: z.number().int().gt(0).optional(),
    cacheTtl1h: z.boolean().optional(),
    cachePrefixPointsDefault: z.boolean().optional(),
    reasoningReplay: z.boolean().optional(),
    purposes: z.boolean().optional(),
  })
  .strict();

/** What the model accepts, every field optional: unset means "inherit". See the strict child. */
export const AiPartialInputCapabilitiesSchema = AiPartialInputCapabilitiesObject.readonly();
export type AiPartialInputCapabilities = z.infer<typeof AiPartialInputCapabilitiesSchema>;

/**
 * What the model accepts. `modalities` is what may be sent as content: `text` covers text content and text files alike;
 * a binding without a text-file block inlines the file. `limits` bounds the non-text modalities (a set limit is checked
 * before the call; unset is unchecked). `maxTokens` is the context window, the text modality's `maxContextLength`.
 * `parameters` is the request parameters it takes. `inputsPerCall` is how many inputs one embedding call takes;
 * `mixedInputs` says whether one call may embed a text and an image as ONE vector (false: one vector per input).
 *
 * `reasoningReplay` is false for a model that fails when an earlier turn's reasoning is sent back (Kimi K3 on Converse):
 * the client drops those blocks from the history before the call. `cacheAfterToolResults` is false for a model that
 * takes a cache point after text but refuses one after tool results (GLM 5.3 on Converse): the loop puts its cache
 * point on the person's last message instead. Both, and `cachePoints`, are our own extensions to the standard.
 *
 * `cacheMinTokens` is the least the whole prefix before a cache point must be for the provider to cache it (a point on a
 * shorter prefix is accepted and silently ignored: Bedrock documents 512 to 4,096 by model); `cachePointsMax` is how many
 * cache points one request may carry; `cacheTtl1h` is whether a point may ask for the 1-hour lifetime. All three are unset
 * where the provider's documentation does not say: the loop then places only its one point at the end of the last message,
 * and never skips it for size. `cachePrefixPointsDefault` says the prefix points (after the tool list and after the system block) are on for this
 * model unless the agent's `generation.cachePrefixPoints` says otherwise: it is set only for Anthropic Claude models.
 */
export const AiInputCapabilitiesSchema = AiPartialInputCapabilitiesObject.extend({
  modalities: AiFileMediumSetSchema.min(1),
  limits: AiModalityLimitsSchema.default(() => AiModalityLimitsSchema.parse({})),
  maxTokens: z.number().int().gt(0),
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

// ── output ─────────────────────────────────────────────────────────────────────

const AiDimensionSetSchema = z.set(z.number().int());

/** The object behind `AiPartialOutputCapabilitiesSchema`, kept bare so it can be extended. */
export const AiPartialOutputCapabilitiesObject = z
  .object({
    modalities: z.set(AiOutputModalitySchema).optional(),
    maxTokens: z.number().int().gt(0).optional(),
    streaming: z.boolean().optional(),
    dimensions: AiDimensionSetSchema.optional(),
    normalize: z.boolean().optional(),
  })
  .strict();

/** What the model produces, every field optional: unset means "inherit". See the strict child. */
export const AiPartialOutputCapabilitiesSchema = AiPartialOutputCapabilitiesObject.readonly();
export type AiPartialOutputCapabilities = z.infer<typeof AiPartialOutputCapabilitiesSchema>;

/**
 * What the model produces. `modalities` says which; the rest qualifies one: `maxTokens` and `streaming` belong to text,
 * `dimensions` and `normalize` to embeddings. `dimensions` is the standard's `ParameterDescriptor` of type enum: its
 * `values` are the set, and its `default` is not a capability but the catalogue's `defaults.dimensions`
 * (`dimensionsDescriptor` puts them together).
 */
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

// ── both sides ─────────────────────────────────────────────────────────────────

/** The object behind `AiPartialModelCapabilitiesSchema`, kept bare so `AiModelSettings` can extend it. */
export const AiPartialModelCapabilitiesObject = z
  .object({
    input: AiPartialInputCapabilitiesSchema.default({}),
    output: AiPartialOutputCapabilitiesSchema.default({}),
  })
  .strict();

/**
 * Both sides, partial: what a lab publishes, a provider defaults or a provider model overrides. The catalogue layers
 * these and resolves them into the strict child.
 */
export const AiPartialModelCapabilitiesSchema = AiPartialModelCapabilitiesObject.readonly();
export type AiPartialModelCapabilities = z.infer<typeof AiPartialModelCapabilitiesSchema>;

/**
 * Both sides, complete: what one address means right now, as `resolve()` returns it. A preset below is one of these.
 * Checked by the client through `unsupportedSettings` before the call.
 */
export const AiModelCapabilitiesSchema = AiPartialModelCapabilitiesObject.extend({
  input: AiInputCapabilitiesSchema,
  output: AiOutputCapabilitiesSchema,
})
  .strict()
  .readonly();
export type AiModelCapabilities = z.infer<typeof AiModelCapabilitiesSchema>;

// ── accessors: the facts read from the sets ────────────────────────────────────

/** Whether the model generates `modality`. */
export function produces(capabilities: AiModelCapabilities, modality: AiOutputModality): boolean {
  return capabilities.output.modalities.has(modality);
}

/** Whether the model takes `medium` as input. */
export function accepts(capabilities: AiModelCapabilities, medium: AiFileMedium): boolean {
  return capabilities.input.modalities.has(medium);
}

/** Whether the model takes the request parameter. */
export function supports(capabilities: AiModelCapabilities, parameter: AiParameter): boolean {
  return capabilities.input.parameters.has(parameter);
}

/** Whether a call may declare tools. */
export function supportsTools(capabilities: AiModelCapabilities): boolean {
  return supports(capabilities, AiParameter.Tools);
}

/** Whether the model produces a response in a schema natively: it takes `structured_outputs` or `response_format`. */
export function supportsStructuredOutput(capabilities: AiModelCapabilities): boolean {
  return supports(capabilities, AiParameter.StructuredOutputs) || supports(capabilities, AiParameter.ResponseFormat);
}

/** Whether the model reasons at all. */
export function reasons(capabilities: AiModelCapabilities): boolean {
  return capabilities.input.reasoning.supportedEfforts.size > 0;
}

/**
 * The text modality's limits: the context window, which is `input.maxTokens`, and the characters one text may have
 * (`limits.text.maxChars`), when set.
 */
export function textLimits(capabilities: AiModelCapabilities): {
  readonly maxContextLength: number;
  readonly maxChars?: number;
} {
  const maxChars = capabilities.input.limits.text?.maxChars;
  return maxChars === undefined
    ? { maxContextLength: capabilities.input.maxTokens }
    : { maxContextLength: capabilities.input.maxTokens, maxChars };
}

/** The limits of a non-text input modality, or `undefined` when none are set. */
export function mediaLimits(capabilities: AiModelCapabilities, medium: AiFileMedium): AiMediaLimits | undefined {
  return medium === AiFileMedium.Text ? undefined : capabilities.input.limits[medium];
}

/**
 * Why a file of `mediaType` and `bytes` (`null` when its size is not known: a URI, a provider file) is beyond
 * `limits`, or `null` when it fits or nothing is set.
 */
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

/** The most files of one medium a call may carry, or `undefined` when unlimited. */
export function maxItems(limits: AiMediaLimits | undefined): number | undefined {
  return limits !== undefined && "maxItems" in limits ? limits.maxItems : undefined;
}

/** The standard's `ParameterDescriptor` of the embedding dimensions: an enum of the values, with the default if given. */
export function dimensionsDescriptor(
  output: AiOutputCapabilities,
  defaultValue?: number,
): { readonly type: "enum"; readonly values: readonly number[]; readonly default?: number } {
  const values = [...output.dimensions].sort((a, b) => a - b);
  return defaultValue === undefined ? { type: "enum", values } : { type: "enum", values, default: defaultValue };
}

// ── presets: the common combinations, spelled once ─────────────────────────────

const TEXT: ReadonlySet<AiFileMedium> = new Set<AiFileMedium>([AiFileMedium.Text]);

function withText(extra: Iterable<AiFileMedium>): Set<AiFileMedium> {
  return new Set<AiFileMedium>([...TEXT, ...extra]);
}

export type TextOutOptions = {
  readonly contextTokens: number;
  readonly outputTokens: number;
  /** Takes `tools` and `tool_choice`. Default true. */
  readonly tools?: boolean;
  readonly streaming?: boolean;
  /** Takes `structured_outputs` and `response_format`. Default false. */
  readonly structured?: boolean;
  /** The reasoning object, or `reasoningFromEfforts(...)`; unset is a model that does not reason. */
  readonly reasoning?: AiPartialReasoningCapabilities;
  readonly reasoningReplay?: boolean;
  /** Takes `temperature` and `top_p`. Default true. */
  readonly sampling?: boolean;
  /** Further parameters the model takes beyond the ones the flags above give. */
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

/** The parameters a text preset gives for its flags. */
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

/** A chat model that also takes files: text plus `modalities` in, text out. */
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

/** A chat model: text in, text out, tools by default. */
export function textInTextOut(options: TextOutOptions): AiModelCapabilities {
  return multimodalInTextOut({ ...options, modalities: [] });
}

export type EmbeddingOutOptions = {
  readonly inputTokens: number;
  readonly dimensions: Iterable<number>;
  readonly normalize?: boolean;
  readonly purposes?: boolean;
  /** Inputs per call. Default 1. */
  readonly inputsPerCall?: number;
  /** One call may embed a text and an image as one vector. Default false. */
  readonly mixedInputs?: boolean;
  readonly limits?: AiModalityLimits;
};

/** An embedding model that also takes files: text plus `modalities` in, vectors out. */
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

/** An embedding model: text in, one vector per input out. */
export function textInEmbeddingOut(options: EmbeddingOutOptions): AiModelCapabilities {
  return multimodalInEmbeddingOut({ ...options, modalities: [] });
}

/** A generator of one non-text modality (image, audio, video, decisions or rerank) from a text prompt. */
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
