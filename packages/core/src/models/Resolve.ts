/** Resolution: the one merge rule that turns a provider model and its lab model into the resolved model, with its pricing. */

import { systemClock } from "../Clock";
import { AiReasoningEffort } from "../generation/Settings";
import { adaptReasoningEffort } from "../reasoning/Choices";
import {
  AiInputCapabilitiesSchema,
  AiModelCapabilitiesSchema,
  AiOutputCapabilitiesSchema,
  AiOutputModality,
  AiParameter,
  produces,
  supports,
} from "./Capabilities";
import type { AiModalityLimits, AiModelCapabilities } from "./Capabilities";
import { AiModelDefaultsSchema, AiModelSettingsSchema, AiResolutionError, AiResolvedModelSchema, definedEntries, providerModelAddress, strict } from "./Cards";
import type { Values } from "./Cards";
import type { AiLabModel, AiModelDefaults, AiModelSettings, AiProvider, AiProviderModel, AiResolvedModel } from "./Cards";
import { AiPricingSchema } from "./Pricing";
import type { AiPricing } from "./Pricing";

const SETS: ReadonlySet<string> = new Set(["modalities", "dimensions", "parameters"]);

/** Raw YAML leaf paths or canonical snake_case paths one user layer set; a canonical parent covers its children. */
export type UserFields = {
  readonly model?: ReadonlySet<string>;
  readonly provider?: ReadonlySet<string>;
  readonly link?: ReadonlySet<string>;
};

/** Records which layer supplied a field path. */
type Mark = (path: string) => void;

const snake = (name: string): string => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** The YAML and resolved shapes name the same fact differently. Provider defaults wrap the same endpoint/override shape. */
function canonicalPaths(path: string): readonly string[] {
  if (path.startsWith("model_defaults.")) return canonicalPaths(path.slice("model_defaults.".length));
  if (path.startsWith("overrides.")) return [path.slice("overrides.".length)];
  if (path.startsWith("reasoning.")) return [`input.${path}`];
  if (path.startsWith("extensions.caching.")) return [`input.${path.slice("extensions.caching.".length)}`];
  if (path.startsWith("extensions.embedding.")) {
    const field = path.slice("extensions.embedding.".length);
    return [`${field === "normalize" ? "output" : "input"}.${field}`];
  }
  if (path.startsWith("default_parameters.")) return [`defaults.${path.slice("default_parameters.".length)}`];
  if (/^architecture\.input_modalities\.\d+\.supported_inputs\.max_context_length$/.test(path)) return ["input.max_tokens"];
  switch (path) {
    case "context_length": return ["input.max_tokens"];
    case "max_completion_tokens":
    case "top_provider.max_completion_tokens": return ["output.max_tokens"];
    case "supported_parameters": return ["input.parameters"];
    case "architecture.input_modalities": return ["input.modalities", "input.limits"];
    case "architecture.output_modalities": return ["output.modalities", "output.dimensions", "defaults.dimensions"];
    default: return [path];
  }
}

function canonicalFields(fields: ReadonlySet<string> | undefined): ReadonlySet<string> | undefined {
  return fields === undefined ? undefined : new Set([...fields].flatMap(canonicalPaths));
}

function covers(fields: ReadonlySet<string>, path: string): boolean {
  for (let end = path.length; end > 0; end = path.lastIndexOf(".", end - 1)) {
    if (fields.has(path.slice(0, end))) {
      return true;
    }
  }
  return false;
}

/**
 * Merge lab settings, then the provider's `modelDefaults`, then the provider model's overrides.
 *
 * Numbers and flags: the later layer wins when it sets a value, in either direction. Sets (modalities, parameters,
 * dimensions, reasoning's supported efforts) and modality limits (formats, maxima): the later layer replaces, and over a
 * lab model may only narrow, because a provider cannot make a model see images or take a parameter. Defaults: the later
 * layer wins, and a call's own settings win over all of them. With no lab model the layers must add up to complete
 * settings.
 *
 * A lab model past its `expiresOn` (at `now`, a UTC date) still resolves; the result is flagged `deprecated`.
 *
 * `sources` (on the result) says, per field, which layer supplied the final value: `model` (the card), `provider_default`
 * (the provider's `modelDefaults`), `link` (the offering's own settings, pricing and discount), or `user` (the layer that
 * supplied it was patched by the user on that field, per `userFields`). Paths are snake_case and dot-joined:
 * `input.<field>`, `output.<field>`, `input.limits.<medium>.<field>`, `input.reasoning.<field>`, `defaults.<field>`,
 * `pricing`, `discount`. A field no layer set has no entry. `userFields` entries are such paths; a parent path
 * (`input.limits`) covers its children. `sources` never changes capabilities, defaults or pricing.
 */
export function resolve(
  provider: AiProvider,
  providerModel: AiProviderModel,
  labModel?: AiLabModel | null,
  now: Date = systemClock.now(),
  userFields: UserFields = {},
): AiResolvedModel {
  const address = providerModelAddress(providerModel);
  const metadata = resolveModelMetadata(provider, providerModel, labModel, userFields);
  const { sources, pricing } = metadata;
  let capabilities: AiModelCapabilities;
  try {
    capabilities = strict(
      definedEntries({ ...metadata.capabilities.input, maxPromptTokens: metadata.maxPromptTokens }),
      definedEntries(metadata.capabilities.output),
    );
  } catch (error) {
    if (error instanceof AiResolutionError) {
      throw new AiResolutionError(`${address} does not resolve to valid settings: ${error.message}`);
    }
    throw error;
  }
  const defaults = metadata.defaults;
  const adaptedDefault = typeof defaults.reasoning === "string" ? adaptReasoningEffort(defaults.reasoning, capabilities.input.reasoning) : undefined;
  const merged = AiModelDefaultsSchema.parse({ ...defaults, ...(adaptedDefault === undefined ? {} : { reasoning: adaptedDefault }) });
  const unhonoured = unhonouredDefault(merged, capabilities);
  if (unhonoured !== null) {
    throw new AiResolutionError(`${address} has a default the model cannot honour: ${unhonoured}`);
  }
  const expiresOn = labModel?.expiresOn;
  const deprecated = expiresOn !== undefined && now.toISOString().slice(0, 10) > expiresOn;
  return AiResolvedModelSchema.parse({
    provider,
    model: providerModel,
    capabilities,
    defaults: merged,
    expiresOn,
    deprecated,
    pricing,
    discount: metadata.discount,
    sources,
  });
}

export type ResolvedModelMetadata = {
  readonly capabilities: Pick<AiModelSettings, "input" | "output">;
  readonly defaults: AiModelDefaults;
  readonly sources: Record<string, "model" | "provider_default" | "link" | "user">;
  readonly pricing?: AiPricing;
  readonly discount?: number;
  readonly maxPromptTokens?: number;
};

/** The same layer merge used for execution, without inventing fields required only when executing a call. Illegal narrowing still fails. */
export function resolveModelMetadata(
  provider: AiProvider,
  providerModel: AiProviderModel,
  labModel?: AiLabModel | null,
  userFields: UserFields = {},
): ResolvedModelMetadata {
  const address = providerModelAddress(providerModel);
  if (providerModel.providerId !== provider.id) {
    throw new AiResolutionError(`provider model ${address} is not served by '${provider.id}'`);
  }
  if (providerModel.labModelId !== undefined && (!labModel || labModel.id !== providerModel.labModelId)) {
    throw new AiResolutionError(`${address} names lab model '${providerModel.labModelId}', not given`);
  }
  const layers: AiModelSettings[] = [provider.modelDefaults, providerModel.settings];
  const origins: ("model" | "provider_default" | "link")[] = ["provider_default", "link"];
  if (labModel) {
    layers.unshift(labModel.settings);
    origins.unshift("model");
  }
  const sources: Record<string, "model" | "provider_default" | "link" | "user"> = {};
  const baseInput: Values = {};
  const baseOutput: Values = {};
  const defaults: Values = {};
  layers.forEach((layer, position) => {
    const narrowOnly = !!labModel && position > 0;
    const origin = origins[position]!;
    const touched = canonicalFields(userFields[origin === "provider_default" ? "provider" : origin]);
    const mark: Mark = (path) => {
      sources[path] = touched !== undefined && covers(touched, path) ? "user" : origin;
    };
    apply(baseInput, definedEntries(layer.input), narrowOnly, "input", mark);
    apply(baseOutput, definedEntries(layer.output), narrowOnly, "output", mark);
    for (const [name, value] of Object.entries(definedEntries(layer.defaults))) {
      defaults[name] = value;
      mark(`defaults.${snake(name)}`);
    }
  });
  const settings = AiModelSettingsSchema.parse({ input: baseInput, output: baseOutput, defaults });
  const pricing = mergePricing(labModel?.pricing, providerModel.pricing);
  if (pricing !== undefined) {
    const origin = providerModel.pricing !== undefined ? "link" : "model";
    const touched = canonicalFields(userFields[origin]);
    sources.pricing = touched !== undefined && [...touched].some(path => path === "pricing" || path.startsWith("pricing.")) ? "user" : origin;
    for (const [field, value] of Object.entries(pricing)) {
      if (value === undefined || (field === "overrides" && pricing.overrides.length === 0)) continue;
      const own = providerModel.pricing?.[field as keyof AiPricing];
      const fieldOrigin = own !== undefined && (field !== "overrides" || providerModel.pricing!.overrides.length > 0) ? "link" : "model";
      const path = `pricing.${snake(field)}`;
      const patched = canonicalFields(userFields[fieldOrigin]);
      sources[path] = patched !== undefined && covers(patched, path) ? "user" : fieldOrigin;
    }
  }
  if (providerModel.discount !== undefined) {
    sources.discount = userFields.link?.has("discount") ? "user" : "link";
  }
  if (providerModel.maxPromptTokens !== undefined) {
    sources.max_prompt_tokens = userFields.link?.has("max_prompt_tokens") ? "user" : "link";
  }
  return {
    capabilities: { input: settings.input, output: settings.output },
    defaults: settings.defaults,
    pricing,
    discount: providerModel.discount,
    maxPromptTokens: providerModel.maxPromptTokens,
    sources,
  };
}

/**
 * The price list of an offering over its lab model's: a key the offering sets replaces the card's (a price, `discount`),
 * a key it leaves out keeps the card's. `overrides` is one list, not merged entry by entry: when the offering lists any, they
 * replace the card's whole list, else the card's stay. With neither, the model is unpriced (`undefined`).
 */
export function mergePricing(card: AiPricing | undefined, offering: AiPricing | undefined): AiPricing | undefined {
  if (card === undefined || offering === undefined) {
    return offering ?? card;
  }
  const { overrides, ...own } = offering;
  return AiPricingSchema.parse({ ...card, ...definedEntries(own), overrides: overrides.length > 0 ? overrides : card.overrides });
}

/**
 * The first default the resolved capabilities refuse, judged the way `unsupportedSettings` judges a call that sets it.
 * A default reaches only the calls of its kind: a provider-wide `reasoning=off`, meant for the chat models, is no
 * concern of an embedding model.
 */
function unhonouredDefault(defaults: AiModelDefaults, capabilities: AiModelCapabilities): string | null {
  if (produces(capabilities, AiOutputModality.Text)) {
    const accepts = capabilities.input;
    const ceiling = capabilities.output.maxTokens;
    if (defaults.maxOutputTokens !== undefined && ceiling !== undefined && defaults.maxOutputTokens > ceiling) {
      return `max_output_tokens=${defaults.maxOutputTokens} above its ${ceiling}`;
    }
    const effort = defaults.reasoning;
    const honoured = accepts.reasoning.supportedEfforts;
    // `off` passes on a model that does not reason at all, as it does on a call
    if (effort !== undefined && !honoured.has(effort) && (honoured.size > 0 || effort !== AiReasoningEffort.Off)) {
      const efforts = [...honoured].sort();
      return `reasoning=${effort}, not one of ${efforts.length > 0 ? `[${efforts.join(", ")}]` : "none"}`;
    }
    if (
      (defaults.temperature !== undefined && !supports(capabilities, AiParameter.Temperature)) ||
      (defaults.topP !== undefined && !supports(capabilities, AiParameter.TopP))
    ) {
      return "temperature or top_p, on a model that takes no sampling settings";
    }
  }
  if (produces(capabilities, AiOutputModality.Embeddings)) {
    const dimensions = capabilities.output.dimensions;
    if (defaults.dimensions !== undefined && !dimensions.has(defaults.dimensions)) {
      return `dimensions=${defaults.dimensions}, not one of [${[...dimensions].sort((a, b) => a - b).join(", ")}]`;
    }
  }
  return null;
}

/** A later layer's set, which over a lab model may not add to the earlier one's. */
function checkNarrower(name: string, current: unknown, value: unknown): void {
  if (current instanceof Set && value instanceof Set) {
    const widened = [...value].filter((member) => !current.has(member)).map(String).sort();
    if (widened.length > 0) {
      throw new AiResolutionError(`a provider may only narrow '${name}'; it adds [${widened.join(", ")}]`);
    }
  }
}

/** Modality limits, merged per modality and per field; over a lab model, formats only shrink and maxima only fall. */
function mergeLimits(current: unknown, patch: AiModalityLimits, narrowOnly: boolean, prefix: string, mark: Mark): Values {
  const merged: Values = { ...(current as Values | undefined) };
  for (const [medium, fields] of Object.entries(patch)) {
    const before = (merged[medium] ?? {}) as Values;
    const after: Values = { ...before };
    for (const [field, value] of Object.entries(fields ?? {})) {
      if (value === undefined) {
        continue;
      }
      const name = `limits.${medium}.${field}`;
      const earlier = before[field];
      if (narrowOnly && earlier !== undefined) {
        if (Array.isArray(value) && Array.isArray(earlier)) {
          checkNarrower(name, new Set(earlier), new Set(value));
        } else if (typeof value === "number" && typeof earlier === "number" && value > earlier) {
          throw new AiResolutionError(`a provider may only narrow '${name}'; it raises ${earlier} to ${value}`);
        }
      }
      after[field] = value;
      mark(`${prefix}.limits.${snake(medium)}.${snake(field)}`);
    }
    merged[medium] = after;
  }
  return merged;
}

/** The reasoning object, merged per field; its supported efforts follow the narrowing rule. */
function mergeReasoning(current: unknown, patch: Values, narrowOnly: boolean, prefix: string, mark: Mark): Values {
  const before = (current ?? {}) as Values;
  const after: Values = { ...before };
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue;
    }
    if (narrowOnly && field === "supportedEfforts") {
      checkNarrower("reasoning.supportedEfforts", before[field], value);
    }
    after[field] = value;
    mark(`${prefix}.reasoning.${snake(field)}`);
  }
  return after;
}

function apply(base: Values, patch: Values, narrowOnly: boolean, prefix: string, mark: Mark): void {
  for (const [name, value] of Object.entries(patch)) {
    const current = base[name];
    if (name === "limits") {
      base[name] = mergeLimits(current, value as AiModalityLimits, narrowOnly, prefix, mark);
      continue;
    }
    if (name === "reasoning") {
      base[name] = mergeReasoning(current, value as Values, narrowOnly, prefix, mark);
      continue;
    }
    if (narrowOnly && SETS.has(name)) {
      checkNarrower(name, current, value);
    }
    base[name] = value;
    mark(`${prefix}.${snake(name)}`);
  }
}
