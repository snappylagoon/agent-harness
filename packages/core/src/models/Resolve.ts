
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
import { AiModelDefaultsSchema, AiResolutionError, AiResolvedModelSchema, definedEntries, providerModelAddress, strict } from "./Cards";
import type { Values } from "./Cards";
import type { AiLabModel, AiModelDefaults, AiModelSettings, AiProvider, AiProviderModel, AiResolvedModel } from "./Cards";
import { AiPricingSchema } from "./Pricing";
import type { AiPricing } from "./Pricing";

const SETS: ReadonlySet<string> = new Set(["modalities", "dimensions", "parameters"]);

export type UserFields = {
  readonly model?: ReadonlySet<string>;
  readonly provider?: ReadonlySet<string>;
  readonly link?: ReadonlySet<string>;
};

type Mark = (path: string) => void;

const snake = (name: string): string => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

function covers(fields: ReadonlySet<string>, path: string): boolean {
  for (let end = path.length; end > 0; end = path.lastIndexOf(".", end - 1)) {
    if (fields.has(path.slice(0, end))) {
      return true;
    }
  }
  return false;
}

export function resolve(
  provider: AiProvider,
  providerModel: AiProviderModel,
  labModel?: AiLabModel | null,
  now: Date = systemClock.now(),
  userFields: UserFields = {},
): AiResolvedModel {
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
    const touched = userFields[origin === "provider_default" ? "provider" : origin];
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
  let capabilities: AiModelCapabilities;
  try {
    capabilities = strict(baseInput, baseOutput);
  } catch (error) {
    if (error instanceof AiResolutionError) {
      throw new AiResolutionError(`${address} does not resolve to valid settings: ${error.message}`);
    }
    throw error;
  }
  const adaptedDefault = typeof defaults.reasoning === "string" ? adaptReasoningEffort(defaults.reasoning, capabilities.input.reasoning) : undefined;
  const merged = AiModelDefaultsSchema.parse({ ...defaults, ...(adaptedDefault === undefined ? {} : { reasoning: adaptedDefault }) });
  const unhonoured = unhonouredDefault(merged, capabilities);
  if (unhonoured !== null) {
    throw new AiResolutionError(`${address} has a default the model cannot honour: ${unhonoured}`);
  }
  const expiresOn = labModel?.expiresOn;
  const deprecated = expiresOn !== undefined && now.toISOString().slice(0, 10) > expiresOn;
  const pricing = mergePricing(labModel?.pricing, providerModel.pricing);
  if (pricing !== undefined) {
    const origin = providerModel.pricing !== undefined ? "link" : "model";
    sources.pricing = userFields[origin]?.has("pricing") ? "user" : origin;
  }
  if (providerModel.discount !== undefined) {
    sources.discount = userFields.link?.has("discount") ? "user" : "link";
  }
  return AiResolvedModelSchema.parse({
    provider,
    model: providerModel,
    capabilities,
    defaults: merged,
    expiresOn,
    deprecated,
    pricing,
    discount: providerModel.discount,
    sources,
  });
}

export function mergePricing(card: AiPricing | undefined, offering: AiPricing | undefined): AiPricing | undefined {
  if (card === undefined || offering === undefined) {
    return offering ?? card;
  }
  const { overrides, ...own } = offering;
  return AiPricingSchema.parse({ ...card, ...definedEntries(own), overrides: overrides.length > 0 ? overrides : card.overrides });
}

function unhonouredDefault(defaults: AiModelDefaults, capabilities: AiModelCapabilities): string | null {
  if (produces(capabilities, AiOutputModality.Text)) {
    const accepts = capabilities.input;
    const ceiling = capabilities.output.maxTokens;
    if (defaults.maxOutputTokens !== undefined && ceiling !== undefined && defaults.maxOutputTokens > ceiling) {
      return `max_output_tokens=${defaults.maxOutputTokens} above its ${ceiling}`;
    }
    const effort = defaults.reasoning;
    const honoured = accepts.reasoning.supportedEfforts;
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

function checkNarrower(name: string, current: unknown, value: unknown): void {
  if (current instanceof Set && value instanceof Set) {
    const widened = [...value].filter((member) => !current.has(member)).map(String).sort();
    if (widened.length > 0) {
      throw new AiResolutionError(`a provider may only narrow '${name}'; it adds [${widened.join(", ")}]`);
    }
  }
}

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
