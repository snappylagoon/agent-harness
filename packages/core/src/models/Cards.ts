/** Catalogue cards and offerings: lab models, providers, provider models, and the resolved model a call runs against. */

import { z } from "zod";

import { AiReasoningEffortSchema } from "../generation/Settings";
import {
  AiInputCapabilitiesSchema,
  AiModelCapabilitiesSchema,
  AiOutputCapabilitiesSchema,
  AiOutputModality,
  AiParameter,
  AiPartialModelCapabilitiesObject,
} from "./Capabilities";
import type { AiModelCapabilities, AiPartialModelCapabilities } from "./Capabilities";
import { AiPricingSchema } from "./Pricing";
import type { AiPricing } from "./Pricing";

const PROVIDER_ID = /^[a-z0-9][a-z0-9-]*$/;

// ── settings: what a model can do, and what a call gets unless told otherwise ──

/** Values a call gets for a knob it leaves unset. Every field optional: unset inherits. */
export const AiModelDefaultsSchema = z
  .object({
    maxOutputTokens: z.number().int().gt(0).optional(),
    temperature: z.number().min(0).max(1).optional(),
    topP: z.number().min(0).max(1).optional(),
    reasoning: AiReasoningEffortSchema.optional(),
    dimensions: z.number().int().gt(0).optional(),
  })
  .strict()
  .readonly();
export type AiModelDefaults = z.infer<typeof AiModelDefaultsSchema>;

/**
 * One shape for every layer: what a lab publishes, what a provider applies beneath all its models, and what one
 * provider model overrides. It is the partial capabilities plus `defaults`, partial throughout (an unset field
 * inherits from the layer below), so a provider says "context is 200k" and nothing else. Completeness is checked where
 * it matters: a lab model on construction, everything else at `resolve()`.
 */
export const AiModelSettingsSchema = AiPartialModelCapabilitiesObject.extend({
  defaults: AiModelDefaultsSchema.default({}),
})
  .strict()
  .readonly();
export type AiModelSettings = z.infer<typeof AiModelSettingsSchema>;

/** Settings from capabilities (a preset, typically) and optional defaults. */
export function modelSettingsOf(
  capabilities: AiPartialModelCapabilities,
  options: { readonly defaults?: AiModelDefaults } = {},
): AiModelSettings {
  return AiModelSettingsSchema.parse({
    input: capabilities.input,
    output: capabilities.output,
    defaults: options.defaults ?? {},
  });
}

/** These settings' capabilities as a complete, validated value; throws `AiResolutionError` when they do not add up to one. */
export function strictCapabilities(settings: AiModelSettings): AiModelCapabilities {
  return strict(definedEntries(settings.input), definedEntries(settings.output));
}

const SETS: ReadonlySet<string> = new Set(["modalities", "dimensions", "parameters"]);
export type Values = Record<string, unknown>;

export function definedEntries(value: object): Values {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

/** Validate merged values into the strict capabilities, naming what is missing when they fall short. */
export function strict(inputValues: Values, outputValues: Values): AiModelCapabilities {
  const inputParsed = AiInputCapabilitiesSchema.safeParse(inputValues);
  const outputParsed = AiOutputCapabilitiesSchema.safeParse(outputValues);
  if (inputParsed.success && outputParsed.success) {
    return AiModelCapabilitiesSchema.parse({ input: inputParsed.data, output: outputParsed.data });
  }
  const issues = [
    ...(inputParsed.success ? [] : inputParsed.error.issues.map((issue) => ({ side: "input", issue }))),
    ...(outputParsed.success ? [] : outputParsed.error.issues.map((issue) => ({ side: "output", issue }))),
  ];
  const missing = [
    ...new Set(
      issues
        .filter(({ issue }) => issue.code === "invalid_type" && issue.message.includes("received undefined"))
        .map(({ side, issue }) => `${side}.${issue.path.join(".")}`),
    ),
  ].sort();
  if (missing.length > 0) {
    throw new AiResolutionError(`missing [${missing.map((name) => `'${name}'`).join(", ")}]`);
  }
  throw new AiResolutionError(issues.map(({ side, issue }) => `${side}: ${issue.message}`).join("; "));
}


// ── the four concepts ──────────────────────────────────────────────────────────

/** The object behind `AiModelSchema`, kept bare so both kinds of model can extend it. */
export const AiModelObject = z
  .object({
    id: z.string().min(1),
    name: z.string().optional(),
    settings: AiModelSettingsSchema.default(() => AiModelSettingsSchema.parse({})),
  })
  .strict();

/**
 * A model in the catalogue: what it is called, and its settings. The base both kinds of model extend, a lab's model and
 * one provider's offering of it, so anything that only needs "a model with settings" takes this, and the settings of
 * either layer are one shape.
 */
export const AiModelSchema = AiModelObject.readonly();
export type AiModel = z.infer<typeof AiModelSchema>;

/** Who made a model. */
export const AiLabSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
  })
  .strict()
  .readonly();
export type AiLab = z.infer<typeof AiLabSchema>;

/** The layers do not add up to a valid model. */
export class AiResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiResolutionError";
  }
}

/**
 * A model as its lab made it, provider-free: `id` is the lab's own name for it.
 *
 * Tightens the base: a lab model is named, and its settings must be complete on their own. The lab layer is the one
 * every provider inherits from, so an incomplete lab model is refused here rather than at every address that uses it.
 */
export const AiLabModelSchema = AiModelObject.extend({
  labId: z.string().min(1),
  name: z.string().min(1),
  settings: AiModelSettingsSchema,
  description: z.string().optional(),
  /** The day (ISO date) the lab retires the model. A model past it still resolves, flagged `deprecated`. */
  expiresOn: z.iso.date().optional(),
  knowledgeCutoff: z.string().min(1).optional(),
  /** The tokenizer family, as the card names it (`Claude`, `GPT`, `Llama3`). */
  tokenizer: z.string().min(1).optional(),
  instructType: z.string().min(1).optional(),
  isModerated: z.boolean().optional(),
  /** The card's list price (`pricing`): the base an offering's own pricing replaces key by key (`mergePricing`). Unset: unpriced. */
  pricing: AiPricingSchema.optional(),
})
  .strict()
  .superRefine((value, ctx) => {
    try {
      strictCapabilities(value.settings);
    } catch (error) {
      if (error instanceof AiResolutionError) {
        ctx.addIssue({ code: "custom", message: `lab model '${value.id}': ${error.message}` });
        return;
      }
      throw error;
    }
  })
  .readonly();
export type AiLabModel = z.infer<typeof AiLabModelSchema>;

export const AiModelSource = {
  /** Its models are listed in the catalogue. */
  Catalogued: "catalogued",
  /** Its models are listed by asking the provider. */
  Discovered: "discovered",
} as const;
export type AiModelSource = (typeof AiModelSource)[keyof typeof AiModelSource];
export const AiModelSourceSchema = z.enum(AiModelSource);

/**
 * An endpoint that serves models. `protocol` picks the binding; `connection` configures it.
 *
 * `credentialRef` names a secret, never holds one. `modelDefaults` applies beneath every model this provider serves,
 * which is how a discovered provider supplies what its API does not declare.
 */
export const AiProviderSchema = z
  .object({
    id: z.string(),
    protocol: z.string().min(1),
    connection: z.record(z.string(), z.unknown()).default(() => ({})),
    credentialRef: z.string().optional(),
    modelSource: AiModelSourceSchema.default(AiModelSource.Catalogued),
    modelDefaults: AiModelSettingsSchema.default(() => AiModelSettingsSchema.parse({})),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!PROVIDER_ID.test(value.id)) {
      ctx.addIssue({ code: "custom", message: `provider id '${value.id}' must match ${PROVIDER_ID.source}` });
    }
  })
  .readonly();
export type AiProvider = z.infer<typeof AiProviderSchema>;

/**
 * One model as one provider serves it. `id` is the provider's own identifier (the wire id, the second half of the
 * address) and `settings` are what this provider serves differently, layered over the lab model's and the provider's
 * `modelDefaults`.
 *
 * With no `labModelId`, `settings` must add up to complete ones: there is nothing to inherit from.
 *
 * An address parses into one (`parseProviderModel`), carrying only the two ids; `resolve` turns the catalogue's row for
 * it into the `AiResolvedModel` a call uses.
 */
export const AiProviderModelSchema = AiModelObject.extend({
  providerId: z.string(),
  labModelId: z.string().optional(),
  enabled: z.boolean().default(true),
  /** The offering's own prompt ceiling, which may be below the context window. */
  maxPromptTokens: z.number().int().gt(0).optional(),
  quantization: z.string().min(1).optional(),
  serviceTier: z.string().min(1).optional(),
  supportsImplicitCaching: z.boolean().optional(),
  /** A fraction 0..1 off the price. Carried here; pricing applies it. */
  discount: z.number().min(0).max(1).optional(),
  /** The provider's display name for the offering, as the endpoint lists it. */
  providerName: z.string().min(1).optional(),
  tag: z.string().min(1).optional(),
  /** A short name for scripts and the live suite (`sonnet55`): letters and digits, unique among the catalogue's offerings. */
  key: z
    .string()
    .regex(/^[A-Za-z0-9]{1,32}$/, "a key is 1 to 32 letters and digits")
    .optional(),
  /** What this offering charges (`pricing`); replaces the lab model's list price key by key (`mergePricing`). Unset: the card's. */
  pricing: AiPricingSchema.optional(),
})
  .strict()
  .superRefine((value, ctx) => {
    if (!PROVIDER_ID.test(value.providerId)) {
      ctx.addIssue({ code: "custom", message: `provider id '${value.providerId}' must match ${PROVIDER_ID.source}` });
    }
  })
  .readonly();
export type AiProviderModel = z.infer<typeof AiProviderModelSchema>;

/**
 * `<provider-id>:<model-id relative to the provider>`, split on the first colon only.
 *
 * Model ids on the providers we run already contain colons (`qwen3.5:4b`, `eu.amazon.nova-2-lite-v1:0`), so the
 * provider id may not: everything after the first `:` is the model id, verbatim, and it is what the provider is called
 * with. Throws when the address has no colon or its parts are not valid.
 */
export function parseProviderModel(address: string): AiProviderModel {
  const split = address.indexOf(":");
  if (split < 0) {
    throw new Error(`address '${address}' is not <provider>:<model>`);
  }
  return AiProviderModelSchema.parse({ providerId: address.slice(0, split), id: address.slice(split + 1) });
}

/** The `<provider>:<model>` address of a provider model. */
export function providerModelAddress(model: AiProviderModel): string {
  return `${model.providerId}:${model.id}`;
}

/** What one address means right now: the provider, the model as the catalogue stores it, and the merged settings. */
export const AiResolvedModelSchema = z
  .object({
    provider: AiProviderSchema,
    model: AiProviderModelSchema,
    capabilities: AiModelCapabilitiesSchema,
    defaults: AiModelDefaultsSchema,
    /** The lab model's `expiresOn`, when it has one. */
    expiresOn: z.iso.date().optional(),
    /** True when `expiresOn` is past. A deprecated model still resolves and still answers; this is for the caller to show. */
    deprecated: z.boolean().default(false),
    /** What a call costs: the lab model's list price with this offering's pricing laid over it (`mergePricing`); unset: unpriced. */
    pricing: AiPricingSchema.optional(),
    /** The offering's `discount` (a fraction 0..1), which `priceUsage` takes over the pricing's own; unset: the pricing's. */
    discount: z.number().min(0).max(1).optional(),
    /** Field path (snake_case, see `resolve`) to the layer that supplied its final value: `model`, `provider_default`, `link` or `user`. */
    sources: z.record(z.string(), z.enum(["model", "provider_default", "link", "user"])).optional(),
  })
  .strict()
  .readonly();
export type AiResolvedModel = z.infer<typeof AiResolvedModelSchema>;

/** The `<provider>:<model>` address a resolved model was asked by. */
export function resolvedAddress(resolved: AiResolvedModel): string {
  return providerModelAddress(resolved.model);
}

/** The provider's own id for the model: what the binding is called with. */
export function wireId(resolved: AiResolvedModel): string {
  return resolved.model.id;
}

