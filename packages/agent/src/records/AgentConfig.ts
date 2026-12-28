import { z } from "zod";

import { dropNulls, merged } from "@agent-harness/core/Authoring";
import { AI_CACHE_TTLS } from "@agent-harness/core/Authoring";
import type { MergeRules } from "@agent-harness/core/Authoring";
import { AI_TEXT_KNOBS, AiTextSelectionSchema, selectionKnobs } from "@agent-harness/core/Authoring";
import { AiPermissionSettingsSchema } from "../tools/Permissions";
import { AiToolAccess, AiToolAccessSchema } from "../tools/Contract";
import { AiGraphRoutingSchema } from "./Routing";
import { AI_LOOP_BUDGET_DEFAULTS, AiLoopBudgetSchema } from "./Context";
import type { AiLoopBudget } from "./Context";
import { OPERATIONS_MERGE_RULES, OperationsSettingsSchema } from "./Settings";


function withDefaults<D extends object>(defaults: D, patch: Partial<D> | null | undefined): D {
  const set = Object.fromEntries(Object.entries(patch ?? {}).filter(([, value]) => value !== undefined));
  return Object.freeze({ ...defaults, ...set }) as D;
}

export const AiAutoApproveSchema = AiToolAccessSchema.refine((level) => level !== AiToolAccess.Unknown, {
  message: "auto_approve is READ, WRITE or DELETE: a tool nobody classified is never approved unasked",
});

export const AiApprovalSettingsSchema = z
  .strictObject({
    autoApprove: AiAutoApproveSchema.nullable().optional(),
    approvalTimeout: z.number().nullable().optional(),
    askTimeout: z.number().nullable().optional(),
    onDeny: z.enum(["end_turn", "tell_model"]).nullable().optional(),
  })
  .readonly();
export type AiApprovalSettings = z.infer<typeof AiApprovalSettingsSchema>;
export const AI_APPROVAL_DEFAULTS = {
  autoApprove: null,
  approvalTimeout: 90,
  askTimeout: null,
  onDeny: null,
} as const satisfies Required<AiApprovalSettings>;
export type AiResolvedApprovalSettings = Required<AiApprovalSettings>;
export function resolveApprovalSettings(settings?: AiApprovalSettings | null): AiResolvedApprovalSettings {
  return withDefaults<AiResolvedApprovalSettings>(AI_APPROVAL_DEFAULTS, settings);
}

export const AiWaitSettingsSchema = z
  .strictObject({
    suspend: z.boolean().optional(),
    deadlineSeconds: z.number().gt(0).nullable().optional(),
  })
  .readonly();
export type AiWaitSettings = z.infer<typeof AiWaitSettingsSchema>;
export const AI_WAIT_DEFAULTS = { suspend: false, deadlineSeconds: 86_400 } as const satisfies Required<AiWaitSettings>;
export type AiResolvedWaitSettings = { readonly suspend: boolean; readonly deadlineSeconds: number | null };
export function resolveWaitSettings(settings?: AiWaitSettings | null): AiResolvedWaitSettings {
  return withDefaults<AiResolvedWaitSettings>(AI_WAIT_DEFAULTS, settings);
}

export const AiRoutingSettingsSchema = z
  .strictObject({
    mode: AiGraphRoutingSchema.optional(),
    model: z.string().min(1).nullable().optional(),
  })
  .readonly();
export type AiRoutingSettings = z.infer<typeof AiRoutingSettingsSchema>;
export const AI_ROUTING_DEFAULTS = { mode: "rules", model: null } as const satisfies Required<AiRoutingSettings>;
export type AiResolvedRoutingSettings = Required<AiRoutingSettings>;
export function resolveRoutingSettings(settings?: AiRoutingSettings | null): AiResolvedRoutingSettings {
  return withDefaults<AiResolvedRoutingSettings>(AI_ROUTING_DEFAULTS, settings);
}

export const AiRecoverySettingsSchema = z
  .strictObject({
    outputTruncated: z.enum(["escalate", "tell_model", "fail"]).optional(),
    maxOutputTokensCeiling: z.number().int().gt(0).nullable().optional(),
    contextWindow: z.enum(["shrink", "fail"]).optional(),
  })
  .readonly();
export type AiRecoverySettings = z.infer<typeof AiRecoverySettingsSchema>;
export const AI_RECOVERY_DEFAULTS = {
  outputTruncated: "escalate",
  maxOutputTokensCeiling: null,
  contextWindow: "shrink",
} as const satisfies Required<AiRecoverySettings>;
export type AiResolvedRecoverySettings = Required<AiRecoverySettings>;
export function resolveRecoverySettings(settings?: AiRecoverySettings | null): AiResolvedRecoverySettings {
  return withDefaults<AiResolvedRecoverySettings>(AI_RECOVERY_DEFAULTS, settings);
}

export const AiAgentGenerationSettingsSchema = z
  .preprocess(
    dropNulls,
    z.strictObject({
      text: AiTextSelectionSchema.optional(),
      promptCaching: z.boolean().optional(),
      cachePrefixPoints: z.boolean().optional(),
      cacheTtl: z.enum(AI_CACHE_TTLS).optional(),
      thinkingTags: z.boolean().optional(),
      recovery: AiRecoverySettingsSchema.optional(),
    }),
  )
  .readonly();
export type AiAgentGenerationSettings = z.infer<typeof AiAgentGenerationSettingsSchema>;

export const AiToolSettingsSchema = z
  .preprocess(
    dropNulls,
    z.strictObject({
      enabled: z.array(z.string()).readonly().optional(),
      access: AiToolAccessSchema.optional(),
      maxConcurrent: z.number().int().min(1).optional(),
      maxAttempts: z.number().int().min(1).optional(),
    }),
  )
  .readonly();
export type AiToolSettings = z.infer<typeof AiToolSettingsSchema>;
export const AI_TOOL_DEFAULTS = { maxConcurrent: 4, maxAttempts: 3 } as const;
export type AiResolvedToolSettings = {
  readonly enabled?: readonly string[];
  readonly access?: AiToolAccess;
  readonly maxConcurrent: number;
  readonly maxAttempts: number;
};
export function resolveToolSettings(settings?: AiToolSettings | null): AiResolvedToolSettings {
  return withDefaults<AiResolvedToolSettings>(AI_TOOL_DEFAULTS, settings);
}

export const AiLoopBudgetPatchSchema = z
  .strictObject({
    maxSteps: z.number().int().min(1).nullable().optional(),
    maxTotalTokens: z.number().int().min(1).nullable().optional(),
    maxSeconds: z.number().gt(0).nullable().optional(),
    wrapUpSeconds: z.number().gt(0).nullable().optional(),
    maxCostUsd: z.number().gt(0).nullable().optional(),
    maxOperationTokens: z.number().int().min(1).nullable().optional(),
    countCachedTokens: z.boolean().optional(),
    softSeconds: z.boolean().optional(),
    toolsDisabled: z.boolean().optional(),
  })
  .readonly();
export type AiLoopBudgetPatch = z.infer<typeof AiLoopBudgetPatchSchema>;
export function resolveLoopBudget(patch?: AiLoopBudgetPatch | null): AiLoopBudget {
  return AiLoopBudgetSchema.parse(withDefaults({ ...AI_LOOP_BUDGET_DEFAULTS }, patch));
}

const FLAT_TOOLS: readonly (readonly [string, string])[] = [
  ["grant", "enabled"],
  ["maxConcurrentTools", "maxConcurrent"],
];

function flatForms(data: unknown, ctx: z.core.$RefinementCtx<unknown>): unknown {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return data;
  }
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== null && value !== undefined),
  );
  const knobs: Record<string, unknown> = {};
  for (const name of Object.keys(out)) {
    if (AI_TEXT_KNOBS.has(name)) {
      knobs[name] = out[name];
      delete out[name];
    }
  }
  if (Object.keys(knobs).length > 0) {
    if ("generation" in out) {
      ctx.issues.push({ code: "custom", message: "give the text knobs flat, or under `generation`, not both", input: data });
      return z.NEVER;
    }
    out.generation = { text: knobs };
  }
  const tools: Record<string, unknown> = {};
  for (const [old, next] of FLAT_TOOLS) {
    if (old in out) {
      tools[next] = out[old];
      delete out[old];
    }
  }
  if (Object.keys(tools).length > 0) {
    if ("tools" in out) {
      ctx.issues.push({ code: "custom", message: "give `grant` and `maxConcurrentTools`, or `tools`, not both", input: data });
      return z.NEVER;
    }
    out.tools = tools;
  }
  return out;
}

export const AiAgentConfigSchema = z
  .preprocess(
    flatForms,
    z.strictObject({
      generation: AiAgentGenerationSettingsSchema.optional(),
      operations: OperationsSettingsSchema.optional(),
      budget: AiLoopBudgetPatchSchema.optional(),
      approvals: AiApprovalSettingsSchema.optional(),
      permissions: AiPermissionSettingsSchema.optional(),
      routing: AiRoutingSettingsSchema.optional(),
      tools: AiToolSettingsSchema.optional(),
      wait: AiWaitSettingsSchema.optional(),
      browser: z.strictObject({ profile: z.string().min(1).max(80).optional() }).readonly().optional(),
      computer: z.strictObject({ profile: z.string().min(1).max(80).optional() }).readonly().optional(),
    }),
  )
  .readonly();
export type AiAgentConfig = z.infer<typeof AiAgentConfigSchema>;

export const AGENT_CONFIG_MERGE_RULES: MergeRules = {
  groups: {
    generation: { groups: { text: {}, recovery: {} } },
    operations: OPERATIONS_MERGE_RULES,
    budget: {},
    approvals: {},
    permissions: {},
    routing: {},
    tools: {},
    wait: {},
    browser: {},
    computer: {},
  },
};

export function aiAgentConfigKnobs(config: AiAgentConfig): Record<string, unknown> {
  const text = config.generation?.text;
  return text === undefined ? {} : selectionKnobs(text);
}

export function aiAgentConfigOverriddenBy(base: AiAgentConfig, over: AiAgentConfig | null | undefined): AiAgentConfig {
  return over === null || over === undefined ? base : merged(base, over, AGENT_CONFIG_MERGE_RULES);
}

const NARROWED_LIMITS = ["maxSteps", "maxTotalTokens", "maxSeconds", "maxCostUsd", "maxOperationTokens"] as const;

function smaller(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : Math.min(a, b);
}

export function aiAgentConfigNarrowedBy(base: AiAgentConfig, over: AiAgentConfig | null | undefined): AiAgentConfig {
  const result = aiAgentConfigOverriddenBy(base, over);
  if (over?.budget === undefined) {
    return result;
  }
  const own: Record<string, unknown> = { ...resolveLoopBudget(base.budget) };
  const asked: Record<string, unknown> = { ...over.budget };
  const narrowed: Record<string, number | null> = {};
  for (const limit of NARROWED_LIMITS) {
    if (asked[limit] !== undefined) {
      narrowed[limit] = smaller(own[limit] as number | null, asked[limit] as number | null);
    }
  }
  return Object.freeze({ ...result, budget: Object.freeze({ ...result.budget, ...narrowed }) });
}
