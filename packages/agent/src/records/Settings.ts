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

/**
 * `AiContextSettings`: the generation settings, extended for the agent.
 *
 * An agent's context carries the settings of its main model (`AiResolvedTextSettings`). It also does small, separate model
 * calls around the conversation: a title, a summary, a decision, the facts worth keeping. Each wants its own model, a few
 * knobs and sometimes its own prompt, so those travel with the same settings, in the context, as a record of what the turn
 * ran with. A stored context shows them; the next turn's settings come from the agent and the request, never from the
 * history it continues.
 *
 *     AiContextSettings          the main model's settings, plus `operations`
 *     OperationsSettings         a default model for all operations, and one settings group per aspect
 *     AspectSettings             one aspect (title, memory, decisions, permission, summaries, catalogue):
 *                                `enabled`, the `executors` chain, the `prompt`, the `budget`, its typed `options`, and
 *                                an override of the same fields per operation (`operations.<operation>`)
 *
 * The aspects and their operations are the table in `core/src/operations/Names.ts`; the schema is built from it, so a new
 * operation is a table entry. `OperationsSettings` is a sparse group: what a layer leaves out inherits, and what no layer
 * sets is the table's default (read the result with `operationSettings`).
 *
 * A plain `AiResolvedTextSettings` is accepted wherever `AiContextSettings` is: it is lifted, with every operation at its
 * defaults. What a model is sent is always the plain settings (`aiContextSettingsForModel`): a provider never sees the
 * operations.
 */

/** The model an executor names to say "the operations' model, else the agent's own". */
export const INHERIT_MODEL = "inherit";

/** Which providers a call may use, in OpenRouter's terms (the spec's `provider` preferences, the subset kept). */
export const ProviderPreferencesSchema = sparseObject({
  order: z.array(z.string().min(1)).readonly().optional(),
  only: z.array(z.string().min(1)).readonly().optional(),
  ignore: z.array(z.string().min(1)).readonly().optional(),
  allow_fallbacks: z.boolean().optional(),
  require_parameters: z.boolean().optional(),
}).readonly();

const confidenceFields = {
  /** The answer's confidence below which the next executor decides (a decision model's). */
  min_confidence: z.number().min(0).max(1).optional(),
  /** Runs and is recorded, never decides. */
  shadow: z.boolean().optional(),
};

/** A chat executor: a text model, its provider preferences and the text knobs of its request (replacing the operation's defaults). */
export const ChatExecutorSchema = sparseObject({
  endpoint: z.literal(ENDPOINT_KINDS.Chat),
  model: z.string().min(1).default(INHERIT_MODEL),
  provider: ProviderPreferencesSchema.optional(),
  request: AiTextGenerationSettingsObject.optional(),
  ...confidenceFields,
}).readonly();

/** What a decision executor's confidence was read under: a calibration id and when it stops being trusted. */
export const CalibrationSchema = sparseObject({
  id: z.string().min(1),
  /** The calibration was made at this instant (ISO 8601); with `max_age_days` it expires that many days later. */
  calibrated_at: z.iso.datetime({ offset: true }).optional(),
  /** Past this instant (ISO 8601) the executor's confidence is no longer trusted: its attempt is `stale_calibration`. */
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

/**
 * A decision model (`decision`): typed answers with a confidence. `request.question` overrides the kind of question the
 * executor asks (default: the operation's own); `request.json_mode` (`auto` when absent) forces the structured or the plain-JSON backend; the labels come from the operation. `min_confidence` has no default floor here;
 * the cascade never takes an answer without a confidence as a decision.
 */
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

/**
 * A reranker: scores candidates against the request. At or above `high` a candidate is picked; at or below `low` it is
 * dropped; in between it is uncertain and goes to the next executor. `max_picks` caps the picks of one turn;
 * `precision_target` is the precision the thresholds were chosen for (kept for the calibration report).
 */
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

/** An embedding model. */
export const EmbeddingsExecutorSchema = sparseObject({
  endpoint: z.literal(ENDPOINT_KINDS.Embedding),
  model: z.string().min(1),
  provider: ProviderPreferencesSchema.optional(),
  ...confidenceFields,
}).readonly();

/** An extraction model: typed fields read from a state. */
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

/** The chain an operation runs when no layer sets one: one chat executor on the operations' model. */
export const DEFAULT_EXECUTORS: readonly ExecutorSettings[] = Object.freeze([ChatExecutorSchema.parse({ endpoint: ENDPOINT_KINDS.Chat })]);

/** A prompt: the operation's whole text (a string or an `AiPrompt`), or only the `guidance` it is given. */
export const PromptSettingSchema = z.union([AiPromptSchema, z.string(), sparseObject({ guidance: z.string().min(1) }).readonly()]);
export type PromptSetting = AiPrompt | string | { readonly guidance: string };

/** The side-call allowance of the operation. */
export const OperationBudgetSchema = sparseObject({ max_tokens: z.number().int().min(1).optional() }).readonly();

/** What every aspect and every override carries, whatever the options. */
export type CommonOperationSettings<Options> = {
  readonly enabled?: boolean;
  readonly executors?: readonly ExecutorSettings[];
  readonly prompt?: PromptSetting;
  readonly budget?: { readonly max_tokens?: number };
  readonly options?: Options;
};

/** One aspect's settings: the common fields, and an override of them per operation. */
export type AspectSettings<A extends AspectId> = CommonOperationSettings<z.infer<(typeof ASPECTS)[A]["options"]>> & {
  readonly operations?: { readonly [N in OperationNameOf<A>]?: CommonOperationSettings<OperationOptions<`${A}.${N}` & OperationId>> };
};

/** What the agent does around the conversation, and with which models: `model` is the default LLM of every operation that names none. */
export type OperationsSettings = { readonly model?: string } & { readonly [A in AspectId]?: AspectSettings<A> };

/** The endpoints every operation of an aspect allows: what an aspect-level chain may name, because every operation inherits it. */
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

/**
 * The operations' settings, under `operations` of a session type, a session and an agent: `model` and one group per aspect,
 * built from the table. Unknown keys, unknown options and an endpoint an operation does not allow are refused.
 */
export const OperationsSettingsSchema = z
  .preprocess(
    dropNulls,
    z.strictObject({
      model: z.string().min(1).optional(),
      ...Object.fromEntries(ASPECT_IDS.map((aspect) => [aspect, aspectSchema(aspect).optional()])),
    }),
  )
  .readonly() as unknown as z.ZodType<OperationsSettings, unknown>;

/** How a layer merges operations: each aspect field by field, its options, budget and per-operation overrides too. */
export const OPERATIONS_MERGE_RULES: MergeRules = {
  groups: Object.fromEntries(
    ASPECT_IDS.map((aspect) => {
      const common = { options: { groups: { labels: {} } }, budget: {} };
      const operations = Object.fromEntries(operationsOfAspect(aspect).map((id) => [OPERATIONS[id].operation, { groups: common }]));
      return [aspect, { groups: { ...common, operations: { groups: operations } } }];
    }),
  ),
};

/** One operation as it runs: what the layers set over the table's defaults. */
export type EffectiveOperation<I extends OperationId> = {
  readonly id: I;
  readonly enabled: boolean;
  readonly executors: readonly ExecutorSettings[];
  readonly prompt: PromptSetting | undefined;
  readonly budget: { readonly max_tokens?: number } | undefined;
  /** The option values: the table's defaults, the aspect's options (for an operation that inherits them), then the override's. */
  readonly options: OperationOptions<I>;
};

type LooseCommon = CommonOperationSettings<Record<string, unknown>>;

/**
 * One operation's settings: the aspect's, the operation's own override over them, and the table's defaults under both. An
 * aspect switched off (`enabled: false`) switches off every operation of it. The aspect's `enabled` and `options` are also
 * the operation's only when the operation inherits them (the aspect's primary operation); the others keep their default
 * unless their own override says.
 */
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

/** `operationSettings` of the operation `aspect.operation` names; null when the table has none. */
export function operationSettingsOf(
  settings: OperationsSettings | undefined,
  aspect: string,
  operation: string,
): EffectiveOperation<OperationId> | null {
  const id = operationIdOf(aspect, operation);
  return id === null ? null : operationSettings(settings, id);
}

/** The address an executor runs on: its own, else the operations' default model, else the agent's main model. */
export function executorModelFor(operations: OperationsSettings | undefined, executor: ExecutorSettings, main: string): string {
  return executor.model === INHERIT_MODEL ? operations?.model || main : executor.model;
}

/** The main model's settings, and the agent's `operations`. */
export type AiContextSettings = AiResolvedTextSettings & { readonly operations: OperationsSettings };

/**
 * Plain settings, or settings with `operations`: both give an `AiContextSettings`. The text settings are validated by
 * core's `AiResolvedTextSettingsSchema` exactly as a model is sent them.
 */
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

/** The plain settings of the main model: all a provider is ever sent. */
export function aiContextSettingsForModel(settings: AiContextSettings | AiResolvedTextSettings): AiResolvedTextSettings {
  const { operations: _operations, ...text } = settings as AiContextSettings;
  return AiResolvedTextSettingsSchema.parse(text);
}

/** `settings` as an agent's, with `operations` (every operation at its defaults when none are given). */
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
