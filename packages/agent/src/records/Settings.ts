import { z } from "zod";

import { dropNulls, sparseObject } from "@agent-harness/core/Authoring";
import type { MergeRules } from "@agent-harness/core/Authoring";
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
  type DecisionJsonMode,
} from "@agent-harness/core/Authoring";
import { AiTextGenerationSettingsObject } from "@agent-harness/core/Authoring";
import type { AiResolvedTextSettings } from "@agent-harness/core/Authoring";
import { AiPromptSchema } from "@agent-harness/core/Authoring";
import { TRIGGER_MODE } from "@agent-harness/core/operations/Options";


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

export const COMPACTION_OPTION_FIELDS = [
  "strategy",
  "window_tokens",
  "summarize_over_tokens",
  "keep_recent_turns",
  "over_ratio",
  "keep_recent_batches",
] as const;

type Loose = Record<string, unknown>;

function isLoose(value: unknown): value is Loose {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Moves the compaction fields from an old options object to the new one: the new value wins. Returns [oldRest, newOptions]. */
function moveCompactionFields(from: unknown, to: unknown): [unknown, unknown] {
  if (!isLoose(from)) {
    return [from, to];
  }
  const rest: Loose = { ...from };
  const target: Loose = isLoose(to) ? { ...to } : {};
  let moved = false;
  for (const field of COMPACTION_OPTION_FIELDS) {
    if (field in rest) {
      if (!(field in target) && rest[field] !== null && rest[field] !== undefined) {
        target[field] = rest[field];
      }
      delete rest[field];
      moved = true;
    }
  }
  if (!moved) {
    return [from, to];
  }
  return [Object.keys(rest).length === 0 ? undefined : rest, target];
}

function withOptions(holder: Loose, options: unknown): Loose {
  const { options: _old, ...others } = holder;
  return options === undefined ? others : { ...others, options };
}

/**
 * Read fallback: older stored settings kept the compaction fields under `summaries`.
 * Returns a copy where they sit under `compaction` (aspect to aspect, session to context). The new key wins. The input stays unchanged.
 */
export function compactionFromLegacy(operations: unknown): unknown {
  return switchAndTriggerFromLegacy(compactionFieldsFromLegacy(operations));
}

function looseAt(value: unknown, key: string): Loose {
  const found = isLoose(value) ? value[key] : undefined;
  return isLoose(found) ? found : {};
}

/** A stored `summarize_over_tokens` is the `every_tokens` trigger. Fields that `explicit` has stay as they are. */
function withTokenTrigger(options: Loose, explicit: readonly Loose[]): Loose {
  const tokens = options.summarize_over_tokens;
  const set = (field: string): unknown => explicit.map((one) => one[field]).find((value) => value !== undefined);
  const mode = set("trigger_mode");
  if (typeof tokens !== "number" || (mode !== undefined && mode !== TRIGGER_MODE.EveryTokens) || set("trigger_tokens") !== undefined) {
    return options;
  }
  // Explicit sizes that leave no room under the old cap would make the migrated settings invalid.
  const { recent_tokens: recent, block_max_tokens: block } = options;
  if (typeof recent === "number" && typeof block === "number" && recent + block >= tokens) {
    return options;
  }
  return { ...options, trigger_mode: TRIGGER_MODE.EveryTokens, trigger_tokens: tokens };
}

/**
 * The old compaction switch, model, prompt and token cap, copied to `compaction`. A value already set there wins.
 * The old values stay: the loop still reads them.
 */
function switchAndTriggerFromLegacy(operations: unknown): unknown {
  if (!isLoose(operations)) {
    return operations;
  }
  const summaries = looseAt(operations, "summaries");
  const session = looseAt(looseAt(summaries, "operations"), "session");
  const compaction: Loose = { ...looseAt(operations, "compaction") };
  const compactionOps = looseAt(compaction, "operations");
  const context: Loose = { ...looseAt(compactionOps, "context") };
  let changed = false;

  if (compaction.enabled === undefined && context.enabled === undefined) {
    const off = summaries.enabled === false || session.enabled === false;
    if (off || session.enabled === true) {
      // On the aspect: the Settings switch writes there, and an operation value would override it.
      compaction.enabled = !off;
      changed = true;
    }
  }
  for (const field of ["executors", "prompt"] as const) {
    const old = session[field] ?? summaries[field];
    if (old !== undefined && compaction[field] === undefined && context[field] === undefined) {
      context[field] = old;
      changed = true;
    }
  }
  const levels = [looseAt(compaction, "options"), looseAt(context, "options")] as const;
  for (const [holder, options] of [[compaction, levels[0]], [context, levels[1]]] as const) {
    const next = withTokenTrigger(options, levels);
    if (next !== options) {
      holder.options = next;
      changed = true;
    }
  }
  if (!changed) {
    return operations;
  }
  if (Object.keys(context).length > 0) {
    compaction.operations = { ...compactionOps, context };
  }
  return { ...operations, compaction };
}

function compactionFieldsFromLegacy(operations: unknown): unknown {
  if (!isLoose(operations) || !isLoose(operations.summaries)) {
    return operations;
  }
  const summaries = operations.summaries;
  const sessionOld = isLoose(summaries.operations) ? summaries.operations.session : undefined;
  const hasAspectOld = isLoose(summaries.options) && COMPACTION_OPTION_FIELDS.some((f) => f in (summaries.options as Loose));
  const hasSessionOld = isLoose(sessionOld) && isLoose(sessionOld.options) && COMPACTION_OPTION_FIELDS.some((f) => f in (sessionOld.options as Loose));
  if (!hasAspectOld && !hasSessionOld) {
    return operations;
  }
  const compaction: Loose = isLoose(operations.compaction) ? { ...operations.compaction } : {};
  let newSummaries: Loose = { ...summaries };
  if (hasAspectOld) {
    const [rest, target] = moveCompactionFields(summaries.options, compaction.options);
    newSummaries = withOptions(newSummaries, rest);
    compaction.options = target;
  }
  if (hasSessionOld) {
    const session = sessionOld as Loose;
    const compactionOps: Loose = isLoose(compaction.operations) ? { ...compaction.operations } : {};
    const context: Loose = isLoose(compactionOps.context) ? { ...compactionOps.context } : {};
    const [rest, target] = moveCompactionFields(session.options, context.options);
    context.options = target;
    compactionOps.context = context;
    compaction.operations = compactionOps;
    const newSession = withOptions(session, rest);
    const ops = { ...(summaries.operations as Loose), session: newSession };
    newSummaries = { ...newSummaries, operations: ops };
  }
  return { ...operations, summaries: newSummaries, compaction };
}

function operationsPreprocess(value: unknown): unknown {
  return compactionFromLegacy(dropNulls(value));
}

export const OperationsSettingsSchema = z
  .preprocess(
    operationsPreprocess,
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
  const source = id === OPERATIONS["compaction.context"].id ? (compactionFromLegacy(settings) as OperationsSettings | undefined) : settings;
  const aspect = (source?.[entry.aspect as AspectId] ?? {}) as LooseCommon & { readonly operations?: Readonly<Record<string, LooseCommon>> };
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

/**
 * Profile default model per operation (`operation_models`), used when the settings set no executor for that operation.
 * Order: a session setting of the operation wins; then this default; then the inherited main model. An aspect-wide executor list does not win over it.
 */
export function operationModelDefault(id: string, models: Readonly<Record<string, string>> | undefined): readonly ExecutorSettings[] | undefined {
  const model = models?.[id];
  return model === undefined || model === "" ? undefined : [ChatExecutorSchema.parse({ endpoint: ENDPOINT_KINDS.Chat, model })];
}

/** The settings with each profile default model added as the operation's executor, unless the settings already set one for that operation. */
export function operationsWithModelDefaults(settings: OperationsSettings | undefined, models: Readonly<Record<string, string>> | undefined): OperationsSettings | undefined {
  let result = settings;
  for (const id of Object.keys(models ?? {})) {
    if (!(id in OPERATIONS)) continue;
    const entry = OPERATIONS[id as OperationId];
    const executors = operationModelDefault(id, models);
    const aspect = (result?.[entry.aspect as AspectId] ?? {}) as LooseCommon & { readonly operations?: Readonly<Record<string, LooseCommon>> };
    const own = aspect.operations?.[entry.operation] ?? {};
    if (executors === undefined || own.executors !== undefined) continue;
    result = { ...result, [entry.aspect]: { ...aspect, operations: { ...aspect.operations, [entry.operation]: { ...own, executors } } } } as OperationsSettings;
  }
  return result;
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
