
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

export const AiModelSettingsSchema = AiPartialModelCapabilitiesObject.extend({
  defaults: AiModelDefaultsSchema.default({}),
})
  .strict()
  .readonly();
export type AiModelSettings = z.infer<typeof AiModelSettingsSchema>;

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

export function strictCapabilities(settings: AiModelSettings): AiModelCapabilities {
  return strict(definedEntries(settings.input), definedEntries(settings.output));
}

const SETS: ReadonlySet<string> = new Set(["modalities", "dimensions", "parameters"]);
export type Values = Record<string, unknown>;

export function definedEntries(value: object): Values {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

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



export const AiModelObject = z
  .object({
    id: z.string().min(1),
    name: z.string().optional(),
    settings: AiModelSettingsSchema.default(() => AiModelSettingsSchema.parse({})),
  })
  .strict();

export const AiModelSchema = AiModelObject.readonly();
export type AiModel = z.infer<typeof AiModelSchema>;

export const AiLabSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
  })
  .strict()
  .readonly();
export type AiLab = z.infer<typeof AiLabSchema>;

export class AiResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiResolutionError";
  }
}

export const AiLabModelSchema = AiModelObject.extend({
  labId: z.string().min(1),
  name: z.string().min(1),
  settings: AiModelSettingsSchema,
  description: z.string().optional(),
  expiresOn: z.iso.date().optional(),
  knowledgeCutoff: z.string().min(1).optional(),
  tokenizer: z.string().min(1).optional(),
  instructType: z.string().min(1).optional(),
  isModerated: z.boolean().optional(),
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
  Catalogued: "catalogued",
  Discovered: "discovered",
} as const;
export type AiModelSource = (typeof AiModelSource)[keyof typeof AiModelSource];
export const AiModelSourceSchema = z.enum(AiModelSource);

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

export const AiProviderModelSchema = AiModelObject.extend({
  providerId: z.string(),
  labModelId: z.string().optional(),
  enabled: z.boolean().default(true),
  maxPromptTokens: z.number().int().gt(0).optional(),
  quantization: z.string().min(1).optional(),
  serviceTier: z.string().min(1).optional(),
  supportsImplicitCaching: z.boolean().optional(),
  discount: z.number().min(0).max(1).optional(),
  providerName: z.string().min(1).optional(),
  tag: z.string().min(1).optional(),
  key: z
    .string()
    .regex(/^[A-Za-z0-9]{1,32}$/, "a key is 1 to 32 letters and digits")
    .optional(),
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

export function parseProviderModel(address: string): AiProviderModel {
  const split = address.indexOf(":");
  if (split < 0) {
    throw new Error(`address '${address}' is not <provider>:<model>`);
  }
  return AiProviderModelSchema.parse({ providerId: address.slice(0, split), id: address.slice(split + 1) });
}

export function providerModelAddress(model: AiProviderModel): string {
  return `${model.providerId}:${model.id}`;
}

export const AiResolvedModelSchema = z
  .object({
    provider: AiProviderSchema,
    model: AiProviderModelSchema,
    capabilities: AiModelCapabilitiesSchema,
    defaults: AiModelDefaultsSchema,
    expiresOn: z.iso.date().optional(),
    deprecated: z.boolean().default(false),
    pricing: AiPricingSchema.optional(),
    discount: z.number().min(0).max(1).optional(),
    sources: z.record(z.string(), z.enum(["model", "provider_default", "link", "user"])).optional(),
  })
  .strict()
  .readonly();
export type AiResolvedModel = z.infer<typeof AiResolvedModelSchema>;

export function resolvedAddress(resolved: AiResolvedModel): string {
  return providerModelAddress(resolved.model);
}

export function wireId(resolved: AiResolvedModel): string {
  return resolved.model.id;
}

