/**
 * The two files a deployment edits to say which models it has: `config/model_labs.yaml` and `config/model_providers.yaml`.
 *
 * Nothing about a model is listed in code. `model_labs.yaml` holds the labs and their model CARDS, provider-free (what the
 * model is: modalities, window, parameters, reasoning, a list price); `model_providers.yaml` holds the PROVIDERS (protocol,
 * connection, defaults) and their OFFERINGS: one model as that provider serves it, naming a card (`lab_model: <lab>/<card id>`)
 * and overriding what it serves differently, or complete on its own. The shapes are OpenRouter's model object and endpoint
 * object (docs/specs/research/openrouter-model-card.md), in snake_case as the naming rule asks; docs/MODELS.md is the reference.
 *
 * This module is protocol-neutral: it knows no binding. It turns the files into the catalogue's values (`AiLab`,
 * `AiLabModel`, `AiProvider`, `AiProviderModel`) and resolves every enabled offering at load, so a bad row is refused ONCE,
 * naming the file, the row and the address. An unknown FIELD is an error; an unknown VALUE of an open enumeration (a modality,
 * a parameter, an effort, a tokenizer ...) is kept out of the capabilities and reported in `warnings`, never fatal.
 *
 * Where the files are, in order: the paths in `AGENT_HARNESS_MODEL_LABS` and `AGENT_HARNESS_MODEL_PROVIDERS`, then
 * `config/` under the working directory, then the copy beside the source. A missing file is empty; a wrong one is an
 * error.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

import { aiReasoningEffortFromStandard } from "../generation/Settings";
import type { AiReasoningEffort } from "../generation/Settings";
import { AiParameterSchema, isInputModality, isOutputModality, partitionModalities } from "./Capabilities";
import {
  AiLabModelSchema,
  AiLabSchema,
  AiModelSettingsSchema,
  AiModelSource,
  AiProviderModelSchema,
  AiProviderSchema,
  AiResolutionError,
  providerModelAddress,
  resolve,
} from "./Catalogue";
import type { AiLab, AiLabModel, AiModelSettings, AiProvider, AiProviderModel } from "./Catalogue";
import { EMPTY_HIDDEN, EMPTY_PATCHED, denormalise, mergeUserLayer, normalise, userRowsOf } from "./Flat";
import type { HiddenIds, PatchedFields } from "./Flat";
import { withLocalSpeech } from "./LocalSpeech";
import { parsePricing } from "./Pricing";
import type { AiPricing } from "./Pricing";

export const MODEL_LABS_ENV = "AGENT_HARNESS_MODEL_LABS";
export const MODEL_PROVIDERS_ENV = "AGENT_HARNESS_MODEL_PROVIDERS";
export const MODEL_LABS_FILE = "model_labs.yaml";
export const MODEL_PROVIDERS_FILE = "model_providers.yaml";
export const MODEL_USER_ENV = "AGENT_HARNESS_MODELS_USER";
export const MODEL_USER_FILE = "models.user.yaml";

// What the standard enumerates for the open enums that are kept as text (docs/specs/research/openrouter-model-card.md, 1.1 and 2.1).
const TOKENIZERS: ReadonlySet<string> = new Set([
  "Router", "Media", "Other", "GPT", "Claude", "Gemini", "Gemma", "Grok", "Cohere", "Nova", "Qwen", "Yi", "DeepSeek", "Mistral",
  "Llama2", "Llama3", "Llama4", "PaLM", "RWKV", "Qwen3",
]);
const INSTRUCT_TYPES: ReadonlySet<string> = new Set([
  "none", "airoboros", "alpaca", "alpaca-modif", "chatml", "claude", "code-llama", "gemma", "llama2", "llama3", "mistral",
  "nemotron", "neural", "openchat", "phi3", "rwkv", "vicuna", "zephyr", "deepseek-r1", "deepseek-v3.1", "qwq", "qwen3",
]);
const QUANTIZATIONS: ReadonlySet<string> = new Set([
  "int4", "int8", "fp4", "mxfp4", "nvfp4", "fp6", "fp8", "mxfp8", "fp16", "bf16", "fp32", "unknown",
]);
const SERVICE_TIERS: ReadonlySet<string> = new Set(["flex", "priority", "ultrafast"]);

// ── the file schemas (snake_case) ──────────────────────────────────────────────

const Text = z.string().min(1);
const PositiveInt = z.number().int().gt(0);
const Fraction = z.number().min(0).max(1);

/** `{ value, unit }`, the standard's measure. */
function measure(unit: string) {
  return z.strictObject({ value: z.number().gt(0), unit: z.literal(unit) });
}

/** A typed input modality (`supported_inputs`), or its bare name. */
const InputModalitySchema = z.union([
  Text,
  z.strictObject({
    type: Text,
    supported_inputs: z
      .strictObject({
        max_context_length: measure("token").optional(),
        max_prompt_length: measure("character").optional(),
        formats: z.array(Text).min(1).optional(),
        max_content_size_bytes: z.union([PositiveInt, measure("byte")]).optional(),
        max_items: PositiveInt.optional(),
        max_pages: PositiveInt.optional(),
        max_duration: measure("second").optional(),
        // the standard's, read and not used
        detail_levels: z.unknown().optional(),
        references: z.unknown().optional(),
        role: z.unknown().optional(),
        sources: z.unknown().optional(),
      })
      .optional(),
    passthrough_parameters: z.unknown().optional(),
  }),
]);

/** The standard's `ParameterDescriptor`. */
const ParameterDescriptorSchema = z.strictObject({
  type: Text,
  values: z.array(z.union([z.string(), z.number()])).optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  unit: z.string().optional(),
  items: z.unknown().optional(),
  properties: z.unknown().optional(),
  max_items: z.number().optional(),
});

const OutputModalitySchema = z.union([
  Text,
  z.strictObject({ type: Text, supported_parameters: z.record(z.string(), ParameterDescriptorSchema).optional() }),
]);

const ReasoningSchema = z.strictObject({
  mandatory: z.boolean().optional(),
  default_enabled: z.boolean().optional(),
  supported_efforts: z.array(Text).nullable().optional(),
  default_effort: Text.optional(),
  supports_max_tokens: z.boolean().optional(),
});
type ReasoningFile = z.infer<typeof ReasoningSchema>;

const NullableNumber = z.number().nullable().optional();

const CardSchema = z.strictObject({
  id: Text,
  name: Text,
  description: z.string().optional(),
  context_length: PositiveInt.optional(),
  architecture: z.strictObject({
    // derived from the arrays by the standard; accepted when a file copied from the API has it, never read
    modality: z.string().nullable().optional(),
    input_modalities: z.array(InputModalitySchema).min(1),
    output_modalities: z.array(OutputModalitySchema).min(1),
    tokenizer: Text.optional(),
    instruct_type: Text.nullable().optional(),
  }),
  top_provider: z
    .strictObject({ max_completion_tokens: PositiveInt.nullable().optional(), is_moderated: z.boolean().optional() })
    .optional(),
  supported_parameters: z.array(Text).default(() => []),
  default_parameters: z
    .strictObject({
      temperature: NullableNumber,
      top_p: NullableNumber,
      top_k: NullableNumber,
      frequency_penalty: NullableNumber,
      presence_penalty: NullableNumber,
      repetition_penalty: NullableNumber,
    })
    .optional(),
  reasoning: ReasoningSchema.optional(),
  expiration_date: z.iso.date().nullable().optional(),
  knowledge_cutoff: Text.nullable().optional(),
  pricing: z.unknown().optional(),
  extensions: z
    .strictObject({
      caching: z
        .strictObject({
          cache_points: z.boolean().optional(),
          cache_after_tool_results: z.boolean().optional(),
          cache_min_tokens: PositiveInt.optional(),
          cache_points_max: PositiveInt.optional(),
          cache_ttl_1h: z.boolean().optional(),
          cache_prefix_points_default: z.boolean().optional(),
          reasoning_replay: z.boolean().optional(),
        })
        .optional(),
      embedding: z
        .strictObject({
          inputs_per_call: PositiveInt.optional(),
          mixed_inputs: z.boolean().optional(),
          normalize: z.boolean().optional(),
          purposes: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
});
type CardFile = z.infer<typeof CardSchema>;

const LabSchema = z.strictObject({ id: Text, name: Text, models: z.array(CardSchema).default(() => []) });
const LabsFileSchema = z.strictObject({ labs: z.array(LabSchema).default(() => []) });

const FormatsFile = z.array(Text).min(1);
const OverridesSchema = z.strictObject({
  input: z
    .strictObject({
      modalities: z.array(Text).min(1).optional(),
      limits: z
        .strictObject({
          text: z.strictObject({ max_chars: PositiveInt.optional() }).optional(),
          image: z.strictObject({ formats: FormatsFile.optional(), max_bytes: PositiveInt.optional(), max_items: PositiveInt.optional() }).optional(),
          file: z
            .strictObject({
              formats: FormatsFile.optional(),
              max_bytes: PositiveInt.optional(),
              max_items: PositiveInt.optional(),
              max_pages: PositiveInt.optional(),
            })
            .optional(),
          audio: z.strictObject({ formats: FormatsFile.optional(), max_bytes: PositiveInt.optional(), max_seconds: z.number().gt(0).optional() }).optional(),
          video: z.strictObject({ formats: FormatsFile.optional(), max_bytes: PositiveInt.optional(), max_seconds: z.number().gt(0).optional() }).optional(),
        })
        .optional(),
      max_tokens: PositiveInt.optional(),
      inputs_per_call: PositiveInt.optional(),
      mixed_inputs: z.boolean().optional(),
      parameters: z.array(Text).optional(),
      reasoning: ReasoningSchema.optional(),
      cache_points: z.boolean().optional(),
      cache_after_tool_results: z.boolean().optional(),
      cache_min_tokens: PositiveInt.optional(),
      cache_points_max: PositiveInt.optional(),
      cache_ttl_1h: z.boolean().optional(),
      cache_prefix_points_default: z.boolean().optional(),
      reasoning_replay: z.boolean().optional(),
      purposes: z.boolean().optional(),
    })
    .optional(),
  output: z
    .strictObject({
      modalities: z.array(Text).min(1).optional(),
      max_tokens: PositiveInt.optional(),
      streaming: z.boolean().optional(),
      dimensions: z.array(PositiveInt).min(1).optional(),
      normalize: z.boolean().optional(),
    })
    .optional(),
  defaults: z
    .strictObject({
      max_output_tokens: PositiveInt.optional(),
      temperature: z.number().optional(),
      top_p: z.number().optional(),
      reasoning: Text.optional(),
      dimensions: PositiveInt.optional(),
    })
    .optional(),
});
type OverridesFile = z.infer<typeof OverridesSchema>;

const OfferingSchema = z.strictObject({
  id: Text,
  lab_model: Text.optional(),
  key: z.string().regex(/^[A-Za-z0-9]{1,32}$/, "a key is 1 to 32 letters and digits").optional(),
  enabled: z.boolean().default(true),
  context_length: PositiveInt.optional(),
  max_completion_tokens: PositiveInt.optional(),
  max_prompt_tokens: PositiveInt.optional(),
  supported_parameters: z.array(Text).optional(),
  pricing: z.unknown().optional(),
  discount: Fraction.optional(),
  quantization: Text.optional(),
  service_tier: Text.optional(),
  supports_implicit_caching: z.boolean().optional(),
  provider_name: Text.optional(),
  tag: Text.optional(),
  overrides: OverridesSchema.optional(),
});
type OfferingFile = z.infer<typeof OfferingSchema>;

const ModelDefaultsSchema = z.strictObject({
  context_length: PositiveInt.optional(),
  max_completion_tokens: PositiveInt.optional(),
  supported_parameters: z.array(Text).optional(),
  overrides: OverridesSchema.optional(),
});

const ProviderSchema = z.strictObject({
  id: Text,
  protocol: Text,
  connection: z.record(z.string(), z.unknown()).default(() => ({})),
  credential_ref: Text.optional(),
  model_source: z.enum(AiModelSource).default(AiModelSource.Catalogued),
  model_defaults: ModelDefaultsSchema.optional(),
  enabled: z.boolean().default(true),
  models: z.array(OfferingSchema).default(() => []),
});
const ProvidersFileSchema = z.strictObject({ providers: z.array(ProviderSchema).default(() => []) });

// ── errors that name the file and the row ──────────────────────────────────────

type Values = Record<string, unknown>;

function isRecord(value: unknown): value is Values {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `labs[0] (anthropic).models[2] (claude-x).architecture.tokenizer`: where in the file a path points, rows by their id. */
function locate(raw: unknown, path: readonly PropertyKey[]): string {
  let text = "";
  let at: unknown = raw;
  for (const step of path) {
    at = isRecord(at) || Array.isArray(at) ? (at as Record<PropertyKey, unknown>)[step] : undefined;
    if (typeof step === "number") {
      const id = isRecord(at) && typeof at["id"] === "string" ? ` (${at["id"]})` : "";
      text += `[${step}]${id}`;
    } else {
      text += text === "" ? String(step) : `.${String(step)}`;
    }
  }
  return text;
}

class Context {
  readonly warnings: string[] = [];

  constructor(
    readonly source: string,
    readonly raw: unknown,
  ) {}

  fail(where: string, message: string): never {
    throw new Error(`${this.source}: ${where === "" ? "" : `${where}: `}${message}`);
  }

  warn(where: string, message: string): void {
    this.warnings.push(`${this.source}: ${where}: ${message}`);
  }

  /** The schema's parse of the raw file, or an error naming the file and the row of the first issue. */
  parse<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
    const parsed = schema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
    const issue = parsed.error.issues[0]!;
    return this.fail(locate(raw, issue.path), issue.message);
  }
}

function yamlOf(text: string, source: string): unknown {
  try {
    return Bun.YAML.parse(text) ?? {};
  } catch (error) {
    throw new Error(`${source} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The error of a core schema that rejected what a row converted to, as the row's. */
function coreFailure(context: Context, where: string, error: unknown): never {
  if (error instanceof z.ZodError) {
    const issue = error.issues[0]!;
    const at = issue.path.map(String).join(".");
    return context.fail(where, `${at === "" ? "" : `${at}: `}${issue.message}`);
  }
  return context.fail(where, error instanceof Error ? error.message : String(error));
}

// ── conversions: the standard's values into the catalogue's ────────────────────

function compact<T extends Values>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

function parameterSet(list: readonly string[], context: Context, where: string): Set<string> {
  const known = new Set<string>();
  const unknown: string[] = [];
  for (const name of list) {
    if (AiParameterSchema.safeParse(name).success) {
      known.add(name);
    } else {
      unknown.push(name);
    }
  }
  if (unknown.length > 0) {
    context.warn(where, `unknown supported parameter(s) [${unknown.join(", ")}] left out of the capabilities`);
  }
  return known;
}

function effortSet(list: readonly string[], context: Context, where: string): Set<AiReasoningEffort> {
  const efforts = new Set<AiReasoningEffort>();
  const unknown: string[] = [];
  for (const name of list) {
    const effort = aiReasoningEffortFromStandard(name);
    if (effort === undefined) {
      unknown.push(name);
    } else {
      efforts.add(effort);
    }
  }
  if (unknown.length > 0) {
    context.warn(where, `unknown reasoning effort(s) [${unknown.join(", ")}] left out of the capabilities`);
  }
  return efforts;
}

function reasoningOf(reasoning: ReasoningFile, context: Context, where: string): Values {
  const efforts = reasoning.supported_efforts ?? undefined;
  let defaultEffort: AiReasoningEffort | undefined;
  if (reasoning.default_effort !== undefined) {
    defaultEffort = aiReasoningEffortFromStandard(reasoning.default_effort);
    if (defaultEffort === undefined) {
      context.warn(where, `unknown default effort '${reasoning.default_effort}' left out of the capabilities`);
    }
  }
  return compact({
    mandatory: reasoning.mandatory,
    defaultEnabled: reasoning.default_enabled,
    supportedEfforts: efforts === undefined ? undefined : effortSet(efforts, context, where),
    defaultEffort,
    supportsMaxTokens: reasoning.supports_max_tokens,
  });
}

function mediumSet(
  names: readonly string[],
  known: (value: string) => boolean,
  context: Context,
  where: string,
  what: string,
): Set<string> {
  const split = partitionModalities(names, known as (value: string) => value is string);
  if (split.unknown.length > 0) {
    context.warn(where, `unknown ${what} modality [${split.unknown.join(", ")}] left out of the capabilities`);
  }
  return new Set(split.known);
}

function warnOpenText(context: Context, where: string, field: string, value: string | null | undefined, known: ReadonlySet<string>): void {
  if (value !== undefined && value !== null && !known.has(value)) {
    context.warn(where, `${field} '${value}' is not one the standard lists (kept)`);
  }
}

type Limits = Record<string, Values>;

function descriptorLimits(
  modality: { readonly type: string } & Partial<Exclude<z.infer<typeof InputModalitySchema>, string>>,
  context: Context,
  where: string,
): { readonly tokens?: number; readonly limits?: Values } {
  const inputs = modality.supported_inputs;
  if (inputs === undefined) {
    return {};
  }
  if (modality.type === "text") {
    return {
      ...(inputs.max_context_length === undefined ? {} : { tokens: inputs.max_context_length.value }),
      ...(inputs.max_prompt_length === undefined ? {} : { limits: { maxChars: inputs.max_prompt_length.value } }),
    };
  }
  const bytes = inputs.max_content_size_bytes;
  const limits = compact({
    formats: inputs.formats,
    maxBytes: bytes === undefined ? undefined : typeof bytes === "number" ? bytes : bytes.value,
    maxItems: inputs.max_items,
    maxPages: inputs.max_pages,
    maxSeconds: inputs.max_duration?.value,
  });
  if (inputs.max_context_length !== undefined || inputs.max_prompt_length !== undefined) {
    context.fail(where, `${modality.type}: max_context_length and max_prompt_length are the text modality's`);
  }
  return Object.keys(limits).length === 0 ? {} : { limits };
}

/** The settings, and the defaults, a card says (the lab layer). */
function cardSettings(card: CardFile, context: Context, where: string): AiModelSettings {
  const input: Values = {};
  const output: Values = {};
  const defaults: Values = {};
  const limits: Limits = {};
  const inputNames: string[] = [];
  let windowTokens = card.context_length;
  for (const entry of card.architecture.input_modalities) {
    const descriptor = typeof entry === "string" ? { type: entry } : entry;
    inputNames.push(descriptor.type);
    const found = descriptorLimits(descriptor, context, where);
    if (found.tokens !== undefined) {
      if (windowTokens !== undefined && windowTokens !== found.tokens) {
        context.fail(where, `context_length ${windowTokens} differs from the text modality's max_context_length ${found.tokens}`);
      }
      windowTokens = found.tokens;
    }
    if (found.limits !== undefined && isInputModality(descriptor.type)) {
      limits[descriptor.type] = found.limits;
    }
  }
  input["modalities"] = mediumSet(inputNames, isInputModality, context, where, "input");
  if (Object.keys(limits).length > 0) {
    input["limits"] = limits;
  }
  input["maxTokens"] = windowTokens;
  input["parameters"] = parameterSet(card.supported_parameters, context, where);
  if (card.reasoning !== undefined) {
    input["reasoning"] = reasoningOf(card.reasoning, context, where);
  }
  const caching = card.extensions?.caching;
  input["cachePoints"] = caching?.cache_points;
  input["cacheAfterToolResults"] = caching?.cache_after_tool_results;
  input["cacheMinTokens"] = caching?.cache_min_tokens;
  input["cachePointsMax"] = caching?.cache_points_max;
  input["cacheTtl1h"] = caching?.cache_ttl_1h;
  input["cachePrefixPointsDefault"] = caching?.cache_prefix_points_default;
  input["reasoningReplay"] = caching?.reasoning_replay;
  const embedding = card.extensions?.embedding;
  input["inputsPerCall"] = embedding?.inputs_per_call;
  input["mixedInputs"] = embedding?.mixed_inputs;
  input["purposes"] = embedding?.purposes;

  const outputNames: string[] = [];
  for (const entry of card.architecture.output_modalities) {
    const descriptor = typeof entry === "string" ? { type: entry } : entry;
    outputNames.push(descriptor.type);
    const dimensions = "supported_parameters" in descriptor ? descriptor.supported_parameters?.["dimensions"] : undefined;
    if (dimensions !== undefined) {
      if (descriptor.type !== "embeddings") {
        context.fail(where, `${descriptor.type}: dimensions belong to the embeddings modality`);
      }
      const values = dimensions.type === "enum" ? dimensions.values : undefined;
      if (values === undefined || !values.every((value) => typeof value === "number" && Number.isInteger(value))) {
        context.fail(where, "dimensions is an enum descriptor with integer values");
      }
      output["dimensions"] = new Set(values.map(Number));
      if (dimensions.default !== undefined) {
        defaults["dimensions"] = dimensions.default;
      }
    }
  }
  output["modalities"] = mediumSet(outputNames, isOutputModality, context, where, "output");
  if (outputNames.includes("text")) {
    output["maxTokens"] = card.top_provider?.max_completion_tokens ?? undefined;
    output["streaming"] = true;
  }
  output["normalize"] = embedding?.normalize;
  const sampling = card.default_parameters;
  if (sampling !== undefined) {
    defaults["temperature"] = sampling.temperature ?? undefined;
    defaults["topP"] = sampling.top_p ?? undefined;
    const ignored = (["top_k", "frequency_penalty", "presence_penalty", "repetition_penalty"] as const).filter(
      (name) => sampling[name] !== undefined && sampling[name] !== null,
    );
    if (ignored.length > 0) {
      context.warn(where, `default_parameters [${ignored.join(", ")}] are carried by no call setting here and are ignored`);
    }
  }
  try {
    return AiModelSettingsSchema.parse({ input: compact(input), output: compact(output), defaults: compact(defaults) });
  } catch (error) {
    return coreFailure(context, where, error);
  }
}

const LIMIT_FIELDS: Readonly<Record<string, string>> = {
  max_chars: "maxChars",
  formats: "formats",
  max_bytes: "maxBytes",
  max_items: "maxItems",
  max_pages: "maxPages",
  max_seconds: "maxSeconds",
};

/** The `overrides` object of a row as partial settings, and the endpoint-shaped fields beside it, which it may not repeat. */
function settingsOf(
  endpoint: {
    readonly contextLength?: number | undefined;
    readonly maxCompletionTokens?: number | undefined;
    readonly supportedParameters?: readonly string[] | undefined;
  },
  overrides: OverridesFile | undefined,
  context: Context,
  where: string,
): AiModelSettings {
  const input: Values = {};
  const output: Values = {};
  const defaults: Values = {};
  const set = (target: Values, name: string, value: unknown, spelled: string): void => {
    if (value === undefined) {
      return;
    }
    if (target[name] !== undefined) {
      context.fail(where, `${spelled} is set twice (as a field of the row and in overrides)`);
    }
    target[name] = value;
  };
  set(input, "maxTokens", endpoint.contextLength, "context_length");
  set(output, "maxTokens", endpoint.maxCompletionTokens, "max_completion_tokens");
  if (endpoint.supportedParameters !== undefined) {
    set(input, "parameters", parameterSet(endpoint.supportedParameters, context, where), "supported_parameters");
  }
  const own = overrides?.input;
  if (own !== undefined) {
    if (own.modalities !== undefined) {
      input["modalities"] = mediumSet(own.modalities, isInputModality, context, where, "input");
    }
    if (own.limits !== undefined) {
      const limits: Limits = {};
      for (const [medium, fields] of Object.entries(own.limits)) {
        limits[medium] = Object.fromEntries(
          Object.entries(fields ?? {}).map(([name, value]) => [LIMIT_FIELDS[name] ?? name, value]),
        );
      }
      input["limits"] = limits;
    }
    set(input, "maxTokens", own.max_tokens, "overrides.input.max_tokens");
    input["inputsPerCall"] = own.inputs_per_call;
    input["mixedInputs"] = own.mixed_inputs;
    if (own.parameters !== undefined) {
      set(input, "parameters", parameterSet(own.parameters, context, where), "overrides.input.parameters");
    }
    if (own.reasoning !== undefined) {
      input["reasoning"] = reasoningOf(own.reasoning, context, where);
    }
    input["cachePoints"] = own.cache_points;
    input["cacheAfterToolResults"] = own.cache_after_tool_results;
    input["cacheMinTokens"] = own.cache_min_tokens;
    input["cachePointsMax"] = own.cache_points_max;
    input["cacheTtl1h"] = own.cache_ttl_1h;
    input["cachePrefixPointsDefault"] = own.cache_prefix_points_default;
    input["reasoningReplay"] = own.reasoning_replay;
    input["purposes"] = own.purposes;
  }
  const out = overrides?.output;
  if (out !== undefined) {
    if (out.modalities !== undefined) {
      output["modalities"] = mediumSet(out.modalities, isOutputModality, context, where, "output");
    }
    set(output, "maxTokens", out.max_tokens, "overrides.output.max_tokens");
    output["streaming"] = out.streaming;
    output["dimensions"] = out.dimensions === undefined ? undefined : new Set(out.dimensions);
    output["normalize"] = out.normalize;
  }
  const settings = overrides?.defaults;
  if (settings !== undefined) {
    let effort: AiReasoningEffort | undefined;
    if (settings.reasoning !== undefined) {
      effort = aiReasoningEffortFromStandard(settings.reasoning);
      if (effort === undefined) {
        context.warn(where, `unknown default effort '${settings.reasoning}' left out`);
      }
    }
    defaults["maxOutputTokens"] = settings.max_output_tokens;
    defaults["temperature"] = settings.temperature;
    defaults["topP"] = settings.top_p;
    defaults["reasoning"] = effort;
    defaults["dimensions"] = settings.dimensions;
  }
  try {
    return AiModelSettingsSchema.parse({ input: compact(input), output: compact(output), defaults: compact(defaults) });
  } catch (error) {
    return coreFailure(context, where, error);
  }
}

function pricingOf(raw: unknown, context: Context, where: string): AiPricing | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  try {
    const parsed = parsePricing(raw);
    if (parsed.skippedOverrides > 0) {
      context.warn(where, `${parsed.skippedOverrides} pricing override(s) with a condition this build does not know were skipped`);
    }
    return parsed.pricing;
  } catch (error) {
    return coreFailure(context, `${where}.pricing`, error);
  }
}

// ── the labs file ──────────────────────────────────────────────────────────────

export type ParsedModelLabs = {
  readonly labs: readonly AiLab[];
  /** Every card, its `id` namespaced by its lab: `<lab>/<card id>`, the address a provider's `lab_model` names. */
  readonly labModels: readonly AiLabModel[];
  /** Open-enum values and ignored fields the file has, each naming the file and the row. Not errors. */
  readonly warnings: readonly string[];
};

/** Parse and check the labs file's text. `source` names it in errors. */
export function parseModelLabs(text: string, source: string): ParsedModelLabs {
  const raw = yamlOf(text, source);
  const context = new Context(source, raw);
  const file = context.parse(LabsFileSchema, raw);
  const labs: AiLab[] = [];
  const labModels: AiLabModel[] = [];
  const seen = new Set<string>();
  file.labs.forEach((lab, labIndex) => {
    const labWhere = `labs[${labIndex}] (${lab.id})`;
    if (seen.has(lab.id)) {
      context.fail(labWhere, `the lab '${lab.id}' is listed twice`);
    }
    seen.add(lab.id);
    try {
      labs.push(AiLabSchema.parse({ id: lab.id, name: lab.name }));
    } catch (error) {
      coreFailure(context, labWhere, error);
    }
    const cards = new Set<string>();
    lab.models.forEach((card, cardIndex) => {
      const where = `${labWhere}.models[${cardIndex}] (${card.id})`;
      if (cards.has(card.id)) {
        context.fail(where, `the card '${card.id}' is listed twice in the lab '${lab.id}'`);
      }
      cards.add(card.id);
      warnOpenText(context, where, "tokenizer", card.architecture.tokenizer, TOKENIZERS);
      warnOpenText(context, where, "instruct_type", card.architecture.instruct_type, INSTRUCT_TYPES);
      const settings = cardSettings(card, context, where);
      try {
        labModels.push(
          AiLabModelSchema.parse(
            compact({
              id: `${lab.id}/${card.id}`,
              labId: lab.id,
              name: card.name,
              settings,
              description: card.description,
              expiresOn: card.expiration_date ?? undefined,
              knowledgeCutoff: card.knowledge_cutoff ?? undefined,
              tokenizer: card.architecture.tokenizer,
              instructType: card.architecture.instruct_type ?? undefined,
              isModerated: card.top_provider?.is_moderated,
              pricing: pricingOf(card.pricing, context, where),
            }),
          ),
        );
      } catch (error) {
        coreFailure(context, where, error);
      }
    });
  });
  return { labs, labModels, warnings: context.warnings };
}

// ── the providers file ─────────────────────────────────────────────────────────

export type ParsedModelProviders = {
  readonly providers: readonly AiProvider[];
  /** Every offering, enabled or not, with its settings, pricing and key. */
  readonly providerModels: readonly AiProviderModel[];
  readonly warnings: readonly string[];
};

/**
 * Parse and check the providers file's text against `labs` (the cards its offerings name). Every enabled offering of an
 * enabled provider is resolved here, so one that does not add up to complete settings is refused now, by file, row and address.
 */
export function parseModelProviders(
  text: string,
  source: string,
  labs: Pick<ParsedModelLabs, "labModels">,
  labsSource = MODEL_LABS_FILE,
): ParsedModelProviders {
  const raw = yamlOf(text, source);
  const context = new Context(source, raw);
  const file = context.parse(ProvidersFileSchema, raw);
  const cards = new Map(labs.labModels.map((card) => [card.id, card]));
  const providers: AiProvider[] = [];
  const providerModels: AiProviderModel[] = [];
  const ids = new Set<string>();
  const keys = new Map<string, string>();
  file.providers.forEach((row, providerIndex) => {
    const providerWhere = `providers[${providerIndex}] (${row.id})`;
    if (ids.has(row.id)) {
      context.fail(providerWhere, `the provider '${row.id}' is listed twice`);
    }
    ids.add(row.id);
    const defaults = row.model_defaults;
    let provider: AiProvider;
    try {
      provider = AiProviderSchema.parse(
        compact({
          id: row.id,
          protocol: row.protocol,
          connection: row.connection,
          credentialRef: row.credential_ref,
          modelSource: row.model_source,
          modelDefaults: settingsOf(
            {
              contextLength: defaults?.context_length,
              maxCompletionTokens: defaults?.max_completion_tokens,
              supportedParameters: defaults?.supported_parameters,
            },
            defaults?.overrides,
            context,
            `${providerWhere}.model_defaults`,
          ),
          enabled: row.enabled,
        }),
      );
    } catch (error) {
      return coreFailure(context, providerWhere, error);
    }
    providers.push(provider);
    const wires = new Set<string>();
    row.models.forEach((offering, offeringIndex) => {
      const where = `${providerWhere}.models[${offeringIndex}] (${offering.id})`;
      if (wires.has(offering.id)) {
        context.fail(where, `${row.id}:${offering.id} is listed twice`);
      }
      wires.add(offering.id);
      if (offering.key !== undefined) {
        const earlier = keys.get(offering.key);
        if (earlier !== undefined) {
          context.fail(where, `the key '${offering.key}' is used twice (also by ${earlier})`);
        }
        keys.set(offering.key, `${row.id}:${offering.id}`);
      }
      const model = offeringOf(offering, row.id, context, where);
      providerModels.push(model);
      if (!offering.enabled || !row.enabled) {
        return;
      }
      let card: AiLabModel | undefined;
      if (offering.lab_model !== undefined) {
        card = cards.get(offering.lab_model);
        if (card === undefined) {
          const names = [...cards.keys()].sort().join(", ") || "none";
          context.fail(where, `lab_model '${offering.lab_model}' is not a card in ${labsSource} (cards: ${names})`);
        }
      }
      try {
        resolve(provider, model, card);
      } catch (error) {
        if (error instanceof AiResolutionError) {
          context.fail(where, error.message);
        }
        throw error;
      }
    });
  });
  return { providers, providerModels, warnings: context.warnings };
}

function offeringOf(offering: OfferingFile, providerId: string, context: Context, where: string): AiProviderModel {
  warnOpenText(context, where, "quantization", offering.quantization, QUANTIZATIONS);
  warnOpenText(context, where, "service_tier", offering.service_tier, SERVICE_TIERS);
  const settings = settingsOf(
    {
      contextLength: offering.context_length,
      maxCompletionTokens: offering.max_completion_tokens,
      supportedParameters: offering.supported_parameters,
    },
    offering.overrides,
    context,
    where,
  );
  try {
    return AiProviderModelSchema.parse(
      compact({
        providerId,
        id: offering.id,
        labModelId: offering.lab_model,
        enabled: offering.enabled,
        maxPromptTokens: offering.max_prompt_tokens,
        quantization: offering.quantization,
        serviceTier: offering.service_tier,
        supportsImplicitCaching: offering.supports_implicit_caching,
        discount: offering.discount,
        providerName: offering.provider_name,
        tag: offering.tag,
        key: offering.key,
        pricing: pricingOf(offering.pricing, context, where),
        settings,
      }),
    );
  } catch (error) {
    return coreFailure(context, where, error);
  }
}

// ── both files ─────────────────────────────────────────────────────────────────

export type ModelFiles = {
  /** The files they came from; `null` when there was none. */
  readonly labsPath: string | null;
  readonly providersPath: string | null;
  /** The user layer's file (where a write goes), even when it is not there yet; `null` when none is configured. */
  readonly userPath: string | null;
  readonly labs: readonly AiLab[];
  readonly labModels: readonly AiLabModel[];
  readonly providers: readonly AiProvider[];
  readonly providerModels: readonly AiProviderModel[];
  readonly warnings: readonly string[];
  /** What the user layer set on a shipped row: list, then row id (card `<lab>/<id>`, link `<provider>:<wire id>`), then the field names. */
  readonly patched: PatchedFields;
  /** Ids of the shipped rows the user layer hides, per list. */
  readonly hidden: HiddenIds;
  /** The user layer's patches and `hidden` for rows that no longer ship; also in `warnings`. */
  readonly orphans: readonly string[];
};

export const EMPTY_MODEL_FILES: ModelFiles = {
  labsPath: null,
  providersPath: null,
  userPath: null,
  patched: EMPTY_PATCHED,
  hidden: EMPTY_HIDDEN,
  orphans: [],
  labs: [],
  labModels: [],
  providers: [],
  providerModels: [],
  warnings: [],
};

type FileText = { readonly text: string; readonly source: string };

/**
 * Parse both files' texts together, with the user layer's text when there is one. The shipped files are parsed first, alone;
 * the user layer is then merged over them as flat rows and the merged files go through the same parser, so an error in a user
 * row is reported as `models.user.yaml` and the row.
 */
export function parseModelFiles(labs: FileText, providers: FileText, user?: FileText): ModelFiles {
  const parsedLabs = parseModelLabs(labs.text, labs.source);
  const parsedProviders = parseModelProviders(providers.text, providers.source, parsedLabs, labs.source);
  if (user !== undefined && user.text.trim() !== "") {
    return userLayerOf(labs, providers, user);
  }
  return {
    labsPath: labs.source,
    providersPath: providers.source,
    userPath: user?.source ?? null,
    patched: EMPTY_PATCHED,
    hidden: EMPTY_HIDDEN,
    orphans: [],
    labs: parsedLabs.labs,
    labModels: parsedLabs.labModels,
    providers: parsedProviders.providers,
    providerModels: parsedProviders.providerModels,
    warnings: [...parsedLabs.warnings, ...parsedProviders.warnings],
  };
}

function userLayerOf(labs: FileText, providers: FileText, user: FileText): ModelFiles {
  const rows = userRowsOf(yamlOf(user.text, user.source), user.source);
  const merged = mergeUserLayer(
    normalise(yamlOf(labs.text, labs.source), yamlOf(providers.text, providers.source)),
    rows,
    user.source,
  );
  const nested = denormalise(merged.catalogue);
  const source = `${user.source} over ${labs.source} and ${providers.source}`;
  const parsedLabs = parseModelLabs(JSON.stringify(nested.labs), source);
  const parsedProviders = parseModelProviders(JSON.stringify(nested.providers), source, parsedLabs, source);
  return {
    labsPath: labs.source,
    providersPath: providers.source,
    userPath: user.source,
    labs: parsedLabs.labs,
    labModels: parsedLabs.labModels,
    providers: parsedProviders.providers,
    providerModels: parsedProviders.providerModels,
    warnings: [...parsedLabs.warnings, ...parsedProviders.warnings, ...merged.orphans],
    patched: merged.patched,
    hidden: merged.hidden,
    orphans: merged.orphans,
  };
}

/** The offerings that are served: enabled, of an enabled provider. */
export function enabledProviderModels(files: Pick<ModelFiles, "providers" | "providerModels">): AiProviderModel[] {
  const enabled = new Set(files.providers.filter((provider) => provider.enabled).map((provider) => provider.id));
  return files.providerModels.filter((model) => model.enabled && enabled.has(model.providerId));
}

/** The lab an offering's card belongs to (`anthropic` for `anthropic/claude-sonnet-5-5`), or `undefined` for a standalone one. */
export function labOf(model: Pick<AiProviderModel, "labModelId">): string | undefined {
  return model.labModelId?.split("/", 1)[0];
}

function fileIn(
  environ: Readonly<Record<string, string | undefined>>,
  variable: string,
  name: string,
): string | null {
  const given = environ[variable];
  if (given !== undefined && given !== "") {
    if (!existsSync(given)) {
      throw new Error(`${variable} is ${given}, which does not exist`);
    }
    return resolvePath(given);
  }
  const candidates = [
    resolvePath(process.cwd(), "config", name),
    fileURLToPath(new URL(`../../../../../config/${name}`, import.meta.url)),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export type ModelFilePaths = {
  readonly labs: string | null;
  readonly providers: string | null;
  /** The user layer's file: the path in `AGENT_HARNESS_MODELS_USER` (it need not exist yet), or `null` when it is not set. */
  readonly user?: string | null;
};

/** The files to read, or `null` for one that is not there: the environment's paths, the working directory's, the ones beside the source. */
export function modelFilePaths(
  environ: Readonly<Record<string, string | undefined>> = process.env,
): { readonly labs: string | null; readonly providers: string | null; readonly user: string | null } {
  const user = environ[MODEL_USER_ENV];
  return {
    labs: fileIn(environ, MODEL_LABS_ENV, MODEL_LABS_FILE),
    providers: fileIn(environ, MODEL_PROVIDERS_ENV, MODEL_PROVIDERS_FILE),
    user: user === undefined || user === "" ? null : resolvePath(user),
  };
}

/** Both files read from `paths`; a path that is `null` is an empty file (a providers file may carry complete offerings and no labs file). */
export function readModelFiles(paths: ModelFilePaths): ModelFiles {
  const labs = paths.labs === null ? { text: "labs: []", source: MODEL_LABS_FILE } : { text: readFileSync(paths.labs, "utf8"), source: paths.labs };
  const providers =
    paths.providers === null
      ? { text: "providers: []", source: MODEL_PROVIDERS_FILE }
      : { text: readFileSync(paths.providers, "utf8"), source: paths.providers };
  const userPath = paths.user ?? null;
  const user = userPath !== null && existsSync(userPath) ? { text: readFileSync(userPath, "utf8"), source: userPath } : undefined;
  const files = parseModelFiles(labs, providers, user);
  return { ...files, labsPath: paths.labs, providersPath: paths.providers, userPath };
}

/** The catalogue a deployment has: from its two files (a missing one is empty), or empty when neither is there; the local speech provider is layered in (`withLocalSpeech`). */
export function loadModelFiles(environ: Readonly<Record<string, string | undefined>> = process.env): ModelFiles {
  const paths = modelFilePaths(environ);
  return withLocalSpeech(paths.labs === null && paths.providers === null ? EMPTY_MODEL_FILES : readModelFiles(paths));
}

/** `<provider>:<wire id>` of the offering with `key` (`sonnet55`), for scripts and the live suite. */
export function addressOfKey(files: Pick<ModelFiles, "providerModels" | "providersPath">, key: string): string {
  const found = files.providerModels.find((model) => model.key === key);
  if (found === undefined) {
    const keys = files.providerModels.flatMap((model) => (model.key === undefined ? [] : [model.key]));
    throw new Error(`no model with the key '${key}' in ${files.providersPath ?? "the catalogue (none)"}: ${keys.join(", ") || "it has none"}`);
  }
  return providerModelAddress(found);
}
