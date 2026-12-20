import { z } from "zod";

import { dropNulls, sparseObject } from "@agent-harness/core/Base";
import type { MergeRules } from "@agent-harness/core/Base";
import {
  AiResolvedTextSettingsSchema,
  QuestionKind,
  ASPECT_IDS,
  ASPECTS,
  ENDPOINT_KINDS,
  OPERATIONS,
  operationIdOf,
  operationsOfAspect,
  type AspectId,
  type EndpointKind,
  type OperationId,
  type OperationNameOf,
  type OperationOptions,
  type AiPrompt,
} from "@agent-harness/core";
import { AiTextGenerationSettingsObject } from "@agent-harness/core/generation/Settings";
import type { AiResolvedTextSettings } from "@agent-harness/core/generation/Settings";
import type { DecisionJsonMode } from "@agent-harness/core";
import { AiPromptSchema } from "@agent-harness/core/Prompt";


export const INHERIT_MODEL = "inherit";

export const ProviderPreferencesSchema = sparseObject({
  order: z.array(z.string().min(1)).readonly().optional(),
  only: z.array(z.string().min(1)).readonly().optional(),
  ignore: z.array(z.string().min(1)).readonly().optional(),
  allow_fallbacks: z.boolean().optional(),
  require_parameters: z.boolean().optional(),
}).readonly();

const confidenceFields = {
  min_confidence: z.number().min(0).max(1).optional(),
  shadow: z.boolean().optional(),
};

export const ChatExecutorSchema = sparseObject({
  endpoint: z.literal(ENDPOINT_KINDS.Chat),
  model: z.string().min(1).default(INHERIT_MODEL),
  provider: ProviderPreferencesSchema.optional(),
  request: AiTextGenerationSettingsObject.optional(),
  ...confidenceFields,
}).readonly();

export const CalibrationSchema = sparseObject({
  id: z.string().min(1),
  calibrated_at: z.iso.datetime({ offset: true }).optional(),
  expires_at: z.iso.datetime({ offset: true }).optional(),
  max_age_days: z.number().positive().optional(),
})
  .superRefine((calibration, ctx) => {
    if (calibration.max_age_days !== undefined && calibration.calibrated_at === undefined) {
      ctx.addIssue({ code: "custom", path: ["calibrated_at"], message: "max_age_days needs calibrated_at" });
    }
  })
  .readonly();
export type CalibrationSettings = z.infer<typeof CalibrationSchema>;

export const DECISION_JSON_MODES = ["auto", "structured", "plain"] as const satisfies readonly DecisionJsonMode[];

export const DecisionExecutorSchema = sparseObject({
  endpoint: z.literal(ENDPOINT_KINDS.Decision),
  model: z.string().min(1),
  provider: ProviderPreferencesSchema.optional(),
  request: sparseObject({
    question: z.enum(Object.values(QuestionKind) as [QuestionKind, ...QuestionKind[]]).optional(),
    json_mode: z.enum(DECISION_JSON_MODES).optional(),
  })
    .readonly()
    .optional(),
  calibration: CalibrationSchema.optional(),
  ...confidenceFields,
}).readonly();

export const RerankExecutorSchema = sparseObject({
  endpoint: z.literal(ENDPOINT_KINDS.Rerank),
  model: z.string().min(1),
  provider: ProviderPreferencesSchema.optional(),
  high: z.number().min(0).max(1),
  low: z.number().min(0).max(1),
  max_picks: z.number().int().min(1).optional(),
  precision_target: z.number().min(0).max(1).optional(),
  calibration: CalibrationSchema.optional(),
  ...confidenceFields,
})
  .superRefine((entry, ctx) => {
    if (!(entry.high > entry.low)) {
      ctx.addIssue({ code: "custom", path: ["high"], message: "high must be above low" });
    }
  })
  .readonly();

export const EmbeddingsExecutorSchema = sparseObject({
  endpoint: z.literal(ENDPOINT_KINDS.Embedding),
  model: z.string().min(1),
  provider: ProviderPreferencesSchema.optional(),
  ...confidenceFields,
}).readonly();

export const ExtractionsExecutorSchema = sparseObject({
  endpoint: z.literal(ENDPOINT_KINDS.Extraction),
  model: z.string().min(1),
  provider: ProviderPreferencesSchema.optional(),
  ...confidenceFields,
}).readonly();

export const ExecutorSchema = z.union([
  ChatExecutorSchema,
  DecisionExecutorSchema,
  RerankExecutorSchema,
  EmbeddingsExecutorSchema,
  ExtractionsExecutorSchema,
]);
export type ExecutorSettings = z.infer<typeof ExecutorSchema>;

export const DEFAULT_EXECUTORS: readonly ExecutorSettings[] = Object.freeze([ChatExecutorSchema.parse({ endpoint: ENDPOINT_KINDS.Chat })]);

export const PromptSettingSchema = z.union([AiPromptSchema, z.string(), sparseObject({ guidance: z.string().min(1) }).readonly()]);
export type PromptSetting = AiPrompt | string | { readonly guidance: string };

export const OperationBudgetSchema = sparseObject({ max_tokens: z.number().int().min(1).optional() }).readonly();

export type CommonOperationSettings<Options> = {
  readonly enabled?: boolean;
  readonly executors?: readonly ExecutorSettings[];
  readonly prompt?: PromptSetting;
  readonly budget?: { readonly max_tokens?: number };
  readonly options?: Options;
};

export type AspectSettings<A extends AspectId> = CommonOperationSettings<z.infer<(typeof ASPECTS)[A]["options"]>> & {
  readonly operations?: { readonly [N in OperationNameOf<A>]?: CommonOperationSettings<OperationOptions<`${A}.${N}` & OperationId>> };
};

export type OperationsSettings = { readonly model?: string } & { readonly [A in AspectId]?: AspectSettings<A> };

function sharedEndpoints(aspect: AspectId): readonly EndpointKind[] {
  const lists = operationsOfAspect(aspect).map((id) => OPERATIONS[id].endpoints as readonly EndpointKind[]);
  return (lists[0] ?? []).filter((kind) => lists.every((list) => list.includes(kind)));
}

function commonShape(options: z.ZodType, allowed: readonly EndpointKind[], where: string) {
  return {
    enabled: z.boolean().optional(),
    executors: z
      .array(ExecutorSchema)
      .min(1)
      .superRefine((executors, ctx) => {
        for (const [index, executor] of executors.entries()) {
          if (!allowed.includes(executor.endpoint)) {
            ctx.addIssue({ code: "custom", path: [index, "endpoint"], message: `${where} takes endpoints ${allowed.join(", ")}, not ${executor.endpoint}` });
          }
        }
      })
      .optional(),
    prompt: PromptSettingSchema.optional(),
    budget: OperationBudgetSchema.optional(),
    options: options.optional(),
  };
}

function aspectSchema(aspect: AspectId): z.ZodType {
  const overrides = Object.fromEntries(
    operationsOfAspect(aspect).map((id) => [
      OPERATIONS[id].operation,
      sparseObject(commonShape(OPERATIONS[id].optionsSchema, OPERATIONS[id].endpoints, id)).readonly().optional(),
    ]),
  );
  return sparseObject({
    ...commonShape(ASPECTS[aspect].options, sharedEndpoints(aspect), aspect),
    operations: sparseObject(overrides).readonly().optional(),
  }).readonly();
}

export const OperationsSettingsSchema = z
  .preprocess(
    dropNulls,
    z.strictObject({
      model: z.string().min(1).optional(),
      ...Object.fromEntries(ASPECT_IDS.map((aspect) => [aspect, aspectSchema(aspect).optional()])),
    }),
  )
  .readonly() as unknown as z.ZodType<OperationsSettings, unknown>;

export const OPERATIONS_MERGE_RULES: MergeRules = {
  groups: Object.fromEntries(
    ASPECT_IDS.map((aspect) => {
      const common = { options: { groups: { labels: {} } }, budget: {} };
      const operations = Object.fromEntries(operationsOfAspect(aspect).map((id) => [OPERATIONS[id].operation, { groups: common }]));
      return [aspect, { groups: { ...common, operations: { groups: operations } } }];
    }),
  ),
};

export type EffectiveOperation<I extends OperationId> = {
  readonly id: I;
  readonly enabled: boolean;
  readonly executors: readonly ExecutorSettings[];
  readonly prompt: PromptSetting | undefined;
  readonly budget: { readonly max_tokens?: number } | undefined;
  readonly options: OperationOptions<I>;
};

type LooseCommon = CommonOperationSettings<Record<string, unknown>>;

export function operationSettings<I extends OperationId>(settings: OperationsSettings | undefined, id: I): EffectiveOperation<I> {
  const entry = OPERATIONS[id];
  const aspect = (settings?.[entry.aspect as AspectId] ?? {}) as LooseCommon & { readonly operations?: Readonly<Record<string, LooseCommon>> };
  const own = aspect.operations?.[entry.operation] ?? {};
  const enabled = aspect.enabled === false ? false : (own.enabled ?? (entry.inherits ? aspect.enabled : undefined) ?? entry.enabled);
  return {
    id,
    enabled,
    executors: own.executors ?? aspect.executors ?? DEFAULT_EXECUTORS,
    prompt: own.prompt ?? aspect.prompt,
    budget: own.budget ?? aspect.budget,
    options: { ...entry.optionDefaults, ...(entry.inherits ? aspect.options : undefined), ...own.options } as OperationOptions<I>,
  };
}

export function operationSettingsOf(
  settings: OperationsSettings | undefined,
  aspect: string,
  operation: string,
): EffectiveOperation<OperationId> | null {
  const id = operationIdOf(aspect, operation);
  return id === null ? null : operationSettings(settings, id);
}

export function executorModelFor(operations: OperationsSettings | undefined, executor: ExecutorSettings, main: string): string {
  return executor.model === INHERIT_MODEL ? operations?.model || main : executor.model;
}

export type AiContextSettings = AiResolvedTextSettings & { readonly operations: OperationsSettings };

export const AiContextSettingsSchema: z.ZodType<AiContextSettings, unknown> = z
  .unknown()
  .transform((value, ctx): AiContextSettings => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      ctx.issues.push({ code: "custom", message: "settings must be an object", input: value });
      return z.NEVER;
    }
    const { operations, ...text } = value as Record<string, unknown>;
    const plain = AiResolvedTextSettingsSchema.safeParse(text);
    const ops = OperationsSettingsSchema.safeParse(operations ?? {});
    for (const result of [plain, ops]) {
      if (!result.success) {
        for (const issue of result.error.issues) {
          ctx.issues.push({ code: "custom", message: issue.message, path: issue.path, input: value });
        }
      }
    }
    if (!plain.success || !ops.success) {
      return z.NEVER;
    }
    return Object.freeze({ ...plain.data, operations: ops.data });
  });

export function aiContextSettingsForModel(settings: AiContextSettings | AiResolvedTextSettings): AiResolvedTextSettings {
  const { operations: _operations, ...text } = settings as AiContextSettings;
  return AiResolvedTextSettingsSchema.parse(text);
}

export function aiContextSettingsLifted(
  settings: AiResolvedTextSettings | AiContextSettings,
  operations?: OperationsSettings,
): AiContextSettings {
  const have = (settings as { operations?: OperationsSettings }).operations;
  if (have !== undefined && operations === undefined) {
    return settings as AiContextSettings;
  }
  return AiContextSettingsSchema.parse({ ...settings, operations: operations ?? have ?? {} });
}
