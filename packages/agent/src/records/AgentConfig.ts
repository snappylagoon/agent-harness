import { z } from "zod";

import { dropNulls, merged } from "@agent-harness/core/Base";
import { AI_CACHE_TTLS } from "@agent-harness/core";
import type { MergeRules } from "@agent-harness/core/Base";
import {
  AI_TEXT_KNOBS,
  AiTextSelectionSchema,
  selectionKnobs,
} from "@agent-harness/core/generation/index";
import { AiPermissionSettingsSchema } from "../tools/Permissions";
import { AiToolAccess, AiToolAccessSchema } from "../tools/Contract";
import { AiGraphRoutingSchema } from "./Routing";
import { AI_LOOP_BUDGET_DEFAULTS, AiLoopBudgetSchema } from "./Context";
import type { AiLoopBudget } from "./Context";
import { OPERATIONS_MERGE_RULES, OperationsSettingsSchema } from "./Settings";

/**
 * `AiAgentConfig`: everything an agent is configured with that is data, in one object, as groups of settings.
 *
 *     AiAgentConfigSchema.parse({
 *       generation: {                                                    // which model for which kind, and its knobs
 *         text: textSelection({ temperature: 0.2, maxOutputTokens: 800 }) },
 *       operations: { model: SMALL },                                    // the side calls
 *       budget: { maxSteps: 8 },                                         // the limits
 *       approvals: { autoApprove: AiToolAccess.Write },
 *       tools: { enabled: ["lookup", "write_note"] },
 *     })
 *     AiAgentConfigSchema.parse({ temperature: 0.2, grant: ["lookup"] })  // the flat forms still work: knobs go to
 *                                                                          // `generation.text`, `grant` to `tools.enabled`
 *
 * **Every group here is sparse** (the Python `merged` reads `model_fields_set`): a field is optional, `undefined` is "left
 * out" and inherits, and `null` is a value where the field allows one (`approvalTimeout: null` waits as long as it takes;
 * `budget.maxSteps: null` is no limit). A request's settings override the agent's only where they set a field, down through
 * the nested objects (`aiAgentConfigOverriddenBy`), so `{ approvals: { autoApprove: Read } }` changes nothing else. The
 * limits can only be narrowed by a request (the `budget` (`aiAgentConfigNarrowedBy`), `autoApprove`, `routing.mode`, `tools.enabled`), and `start` refuses a request
 * that widens them.
 *
 * What a group leaves out has a default, in `AI_*_DEFAULTS`; `resolve*Settings` gives the group with them filled in.
 *
 * What stays out is what is not data: the approver, the redactor, the tools, the skills, the graph, the harness, the
 * clock. What the *context* carries is `AiContextSettings` (the knobs that shaped a turn, and `operations`): never the
 * limits, which belong to the agent, so a stored conversation cannot widen what the agent allows.
 */

/** A group's fields with the defaults of what it leaves out. */
function withDefaults<D extends object>(defaults: D, patch: Partial<D> | null | undefined): D {
  const set = Object.fromEntries(Object.entries(patch ?? {}).filter(([, value]) => value !== undefined));
  return Object.freeze({ ...defaults, ...set }) as D;
}

/** Who may say yes, and for how long they are waited for. */
export const AiAutoApproveSchema = AiToolAccessSchema.refine((level) => level !== AiToolAccess.Unknown, {
  message: "auto_approve is READ, WRITE or DELETE: a tool nobody classified is never approved unasked",
});

/**
 * `autoApprove` is the highest access that runs without asking, for a user's request (`null`: every call above `read` is
 * asked); a request may lower it, never raise it. `approvalTimeout` is the seconds a person has to answer an approval
 * (`null` waits as long as it takes); `askTimeout` the same for a question. `onDeny` is what a person's no, or no answer in
 * time, does: `end_turn` stops the turn there; `tell_model` answers the call with the denial (and the person's words) and
 * the loop goes on. Unset: `end_turn`.
 */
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

/**
 * Whether a turn may wait for a person longer than a process will hold it. Off by default: the hold that runs out is then
 * a denial or a note to the model, as it always was. With `suspend`, a turn that needs an approval or an answer stops (it
 * is *suspended*, its calls left open) and `AiAgent.resume` takes it up when the person has answered, in any process;
 * `deadlineSeconds` is how long the person has, from the suspension (`null`: as long as it takes). With no approver to hold
 * for, a suspending agent suspends at once. A request may turn this off for its turn, not on.
 */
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

/**
 * How the graph routes: by its rules, or by an assistant (`model`: the `<provider>:<model>` that chooses; `null`: the
 * agent's own). A request may lower the mode, never raise it.
 */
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

/**
 * What `generate` does when a call stops on a cap instead of an answer (`engine/Recovery.ts`).
 *
 * `outputTruncated` is a tool call cut off by `maxOutputTokens`: `escalate` asks once more with the cap at
 * `maxOutputTokensCeiling` (`null`: the model card's output maximum, which it never goes past), or one reasoning effort
 * lower when the cap is already there, and then tells the model if that is cut off too; `tell_model` answers the cut-off
 * call with an error and the loop goes on; `fail` ends the turn, as before. `contextWindow` is a conversation the model's
 * window cannot hold: `shrink` asks once more with the largest tool results cut down in what is sent (the transcript keeps
 * them whole); `fail` ends the turn.
 */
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

/**
 * Which model to use for text generation, and its settings: the agent's own model and knobs are `text`. (The model that
 * embeds is the host's, not the agent's.) `promptCaching` is a cache point where the prefix ends, when the model takes one (unset:
 * on). `cachePrefixPoints` adds one after the system block and one after the tool list, for a model whose capabilities
 * give a per-request limit that allows them (unset: on for an Anthropic Claude model, off for every other; `engine/Caching`). `cacheTtl` is how long the provider keeps what
 * a cache point cached, `"5m"` or `"1h"`, for a model that takes the longer one (unset: the provider's default,
 * 5 minutes). `thinkingTags` is `<thinking>` in text streaming as reasoning (`engine/Thinking.ts`; unset: off). `null` is "left
 * out" in this group.
 */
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

/** What the loop does with tools: which it may call, how many at once, and how many tries a call and its repairs get. */
export const AiToolSettingsSchema = z
  .preprocess(
    dropNulls,
    z.strictObject({
      /** The tools it may call, by name; unset: every one its runtime serves. */
      enabled: z.array(z.string()).readonly().optional(),
      /** Maximum tool access level allowed for this agent (e.g. `read` for read-only agents). */
      access: AiToolAccessSchema.optional(),
      /** Calls running at once, per turn (default 4). */
      maxConcurrent: z.number().int().min(1).optional(),
      /** A tool call and the repairs asked for it: the first, and two more (default 3). */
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

/**
 * The limits as a layer sets them: every field optional. `null` is a value here (`maxSteps: null` is no limit), so this
 * group does not drop nulls. `AiLoopBudget` (`Context.ts`) is the complete one a turn carries.
 */
export const AiLoopBudgetPatchSchema = z
  .strictObject({
    maxSteps: z.number().int().min(1).nullable().optional(),
    maxTotalTokens: z.number().int().min(1).nullable().optional(),
    maxSeconds: z.number().gt(0).nullable().optional(),
    maxCostUsd: z.number().gt(0).nullable().optional(),
    maxOperationTokens: z.number().int().min(1).nullable().optional(),
    countCachedTokens: z.boolean().optional(),
  })
  .readonly();
export type AiLoopBudgetPatch = z.infer<typeof AiLoopBudgetPatchSchema>;
/** The complete budget a layer's patch gives: what it left out is the default. */
export function resolveLoopBudget(patch?: AiLoopBudgetPatch | null): AiLoopBudget {
  return AiLoopBudgetSchema.parse(withDefaults({ ...AI_LOOP_BUDGET_DEFAULTS }, patch));
}

// the flat knobs `AiAgentConfig({ temperature })` still take: the text settings' own fields
const FLAT_TOOLS: readonly (readonly [string, string])[] = [
  ["grant", "enabled"],
  ["maxConcurrentTools", "maxConcurrent"],
];

/**
 * The flat forms: a text knob (`temperature: 0.2`) is `generation.text`, `grant` is `tools.enabled` and
 * `maxConcurrentTools` is `tools.maxConcurrent`. Giving a flat form and its group is ambiguous, so it is refused. `null`
 * is "left out", flat or not.
 */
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

/** The agent's configuration, as data, in groups. Every field is optional on a request. */
export const AiAgentConfigSchema = z
  .preprocess(
    flatForms,
    z.strictObject({
      generation: AiAgentGenerationSettingsSchema.optional(),
      operations: OperationsSettingsSchema.optional(),
      budget: AiLoopBudgetPatchSchema.optional(),
      approvals: AiApprovalSettingsSchema.optional(),
      /** Modes and rules (`tools/Permissions.ts`). */
      permissions: AiPermissionSettingsSchema.optional(),
      routing: AiRoutingSettingsSchema.optional(),
      tools: AiToolSettingsSchema.optional(),
      wait: AiWaitSettingsSchema.optional(),
      /** The browser access profile this layer names (docs/BROWSER_PROFILES.md); layers add theirs, none removes another's. */
      browser: z.strictObject({ profile: z.string().min(1).max(80).optional() }).readonly().optional(),
      /** The computer access profile this layer names (docs/COMPUTER.md); layers add theirs, none removes another's. */
      computer: z.strictObject({ profile: z.string().min(1).max(80).optional() }).readonly().optional(),
    }),
  )
  .readonly();
export type AiAgentConfig = z.infer<typeof AiAgentConfigSchema>;

/** How a layer merges the config: every group field by field, down to the operations' own. */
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

/** The text knobs that were set, as the keywords `text()` takes. */
export function aiAgentConfigKnobs(config: AiAgentConfig): Record<string, unknown> {
  const text = config.generation?.text;
  return text === undefined ? {} : selectionKnobs(text);
}

/** These settings with the fields `over` sets, nested objects merged field by field. */
export function aiAgentConfigOverriddenBy(base: AiAgentConfig, over: AiAgentConfig | null | undefined): AiAgentConfig {
  return over === null || over === undefined ? base : merged(base, over, AGENT_CONFIG_MERGE_RULES);
}

const NARROWED_LIMITS = ["maxSteps", "maxTotalTokens", "maxSeconds", "maxCostUsd", "maxOperationTokens"] as const;

/** The smaller of two limits, `null` being no limit. */
function smaller(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : Math.min(a, b);
}

/**
 * The agent's settings with a request's on top, as `aiAgentConfigOverriddenBy`, except that the request's budget can only
 * NARROW: of each limit the turn gets the smaller of the agent's (its default when it left it out) and the request's, and a
 * request's `null` (no limit) leaves the agent's as it is.
 */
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
