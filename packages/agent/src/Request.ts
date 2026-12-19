import { z } from "zod";

import { AiCallerSchema, AiMessageSchema } from "@agent-harness/core";
import { AiSkillSchema } from "./skills/Skill";
import { AiPermissionSettingsSchema } from "./tools/Permissions";
import { AiToolAccessSchema } from "./tools/Contract";
import { AiAutoApproveSchema, AiWaitSettingsSchema } from "./records/AgentConfig";
import { AiLoopBudgetSchema } from "./records/Context";
import { AiRecallSchema } from "./records/Recall";
import { AiTurnNoteSchema } from "./TurnNote";
import { AiGraphRouting, AiGraphRoutingSchema } from "./records/Routing";
import { ModelInputSchema } from "./records/ModelInput";
import type { ModelInput } from "./records/ModelInput";
import { AiContextSettingsSchema, OperationsSettingsSchema, aiContextSettingsForModel } from "./records/Settings";
import { AiAgentResponseSchema } from "./Response";

/**
 * `AiAgentRequest`: what `AiAgent.request()` was asked, frozen, with nothing resolved yet.
 *
 * The `start` node turns it, with the agent's defaults, into the turn's first `AiAgentContext`. Types are checked here;
 * meaning is checked there, so a request that names an unknown model or a not enabled tool comes back as a `failed`
 * response rather than an exception, the way `AiClient` refuses.
 */

/**
 * What an `AiAgent` brings to every request, and a request may override: the model, the instructions and the budget
 * outright, the enabled tools only by narrowing them. `operations`, `permissions` and `wait` are sparse groups: what they
 * leave out is at its default (`resolveWaitSettings`, `aiOperationSettings` ...).
 */
export const AiAgentDefaultsSchema = z
  .strictObject({
    /** A `<provider>:<model>` address. */
    model: z.string().min(1),
    instructions: z.string().nullable().default(null),
    /** A fact (or a list of them, written in that order) told in the turn's user message, not in the system text (`TurnNote.ts`). */
    note: z.union([AiTurnNoteSchema, z.array(AiTurnNoteSchema).readonly()]).nullable().default(null),
    /** The tools this agent may call, by name; `null`: all its runtime serves. */
    enabled: z.array(z.string()).readonly().nullable().default(null),
    /** Maximum tool access level allowed for this agent; `null`: no ceiling. */
    toolAccess: AiToolAccessSchema.nullable().default(null),
    skills: z
      .array(AiSkillSchema)
      .readonly()
      .default(() => []),
    budget: AiLoopBudgetSchema.default(() => AiLoopBudgetSchema.parse({})),
    /** Text knobs every request starts from. */
    settings: z.record(z.string(), z.unknown()).default(() => ({})),
    /** How its graph routes; a request may only lower it. */
    routing: AiGraphRoutingSchema.default(AiGraphRouting.Rules),
    /** The `<provider>:<model>` that routes under `assistant`; `null`: the agent's own. */
    routingModel: z.string().nullable().default(null),
    /** Calls up to this access run without asking, for a user's request. */
    autoApprove: AiAutoApproveSchema.nullable().default(null),
    /** Its mode and rules. */
    permissions: AiPermissionSettingsSchema.default(() => AiPermissionSettingsSchema.parse({})),
    /** What a person's no does to the turn: `end_turn` (unset) or `tell_model`. */
    onDeny: z.string().nullable().default(null),
    /** The small model calls around the conversation. */
    operations: OperationsSettingsSchema.default(() => OperationsSettingsSchema.parse({})),
    /** Whether a turn may suspend for a person, and for how long. */
    wait: AiWaitSettingsSchema.default(() => AiWaitSettingsSchema.parse({})),
  })
  .readonly();
export type AiAgentDefaults = z.infer<typeof AiAgentDefaultsSchema>;

const BASE_CONTEXT_KEYS: ReadonlySet<string> = new Set(["system", "messages", "tools", "settings"]);

/**
 * Any context to continue from: a response's (`AiAgentContext`) or one built from messages (`ModelInput`). A plain one is
 * validated and normalised; an agent's is kept as it is, its extra fields and all, once its base is a well-formed context.
 */
export const AiContextLikeSchema: z.ZodType<ModelInput, unknown> = z.unknown().transform((value, ctx): ModelInput => {
  const fail = (message: string): typeof z.NEVER => {
    ctx.issues.push({ code: "custom", message, input: value });
    return z.NEVER;
  };
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fail("a context is an object");
  }
  const record = value as Record<string, unknown>;
  const settings = AiContextSettingsSchema.safeParse(record.settings);
  if (!settings.success) {
    return fail(settings.error.issues.map((issue) => issue.message).join("; "));
  }
  const base = ModelInputSchema.safeParse({
    system: record.system ?? null,
    messages: record.messages,
    tools: record.tools ?? [],
    settings: aiContextSettingsForModel(settings.data),
  });
  if (!base.success) {
    return fail(base.error.issues.map((issue) => issue.message).join("; "));
  }
  const plain = Object.keys(record).every((key) => BASE_CONTEXT_KEYS.has(key)) && !("operations" in (record.settings as object));
  return plain ? base.data : (value as ModelInput);
});

/**
 * What the caller asked for. Optional fields are `null` when the request left them out.
 *
 * `turnId` is drawn by `request()`, so the run is named before it starts. `input` is the user's message; a string becomes
 * one text part. `conversationId` is the conversation this belongs to, if its owner says. `caller` is who asked, from the
 * platform's authentication: an approval is by them. `autoApprove` lowers the agent's, never raises it; `permissions`
 * narrows the agent's; `tools` narrows the agent's enabled tools, never widens them; `routing` lowers the agent's routing
 * for this turn, never raises it; `suspend` turns suspending off for the turn, never on. `previous` continues a
 * conversation (its context is the history), `context` continues from any history. `stream` is whether `generate`
 * streams; events flow either way. `settings` is any text knob, as `text()` takes them. `recall` is the facts the host
 * found for this turn: on its context, for `memory_recall`.
 */
export const AiAgentRequestSchema = z
  .strictObject({
    turnId: z.string().min(1),
    input: z.union([z.string(), AiMessageSchema]),
    conversationId: z.string().min(1).nullable().default(null),
    caller: AiCallerSchema.nullable().default(null),
    autoApprove: AiAutoApproveSchema.nullable().default(null),
    permissions: AiPermissionSettingsSchema.nullable().default(null),
    previous: AiAgentResponseSchema.nullable().default(null),
    context: AiContextLikeSchema.nullable().default(null),
    instructions: z.string().nullable().default(null),
    model: z.string().nullable().default(null),
    tools: z.array(z.string()).readonly().nullable().default(null),
    toolAccess: AiToolAccessSchema.nullable().default(null),
    budget: AiLoopBudgetSchema.nullable().default(null),
    routing: AiGraphRoutingSchema.nullable().default(null),
    routingModel: z.string().nullable().default(null),
    operations: OperationsSettingsSchema.nullable().default(null),
    suspend: z.boolean().nullable().default(null),
    stream: z.boolean().default(true),
    metadata: z.record(z.string(), z.string()).default(() => ({})),
    settings: z.record(z.string(), z.unknown()).default(() => ({})),
    recall: AiRecallSchema.nullable().default(null),
  })
  .readonly();
export type AiAgentRequest = z.infer<typeof AiAgentRequestSchema>;
