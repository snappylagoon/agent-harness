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


export const AiAgentDefaultsSchema = z
  .strictObject({
    model: z.string().min(1),
    instructions: z.string().nullable().default(null),
    note: z.union([AiTurnNoteSchema, z.array(AiTurnNoteSchema).readonly()]).nullable().default(null),
    enabled: z.array(z.string()).readonly().nullable().default(null),
    toolAccess: AiToolAccessSchema.nullable().default(null),
    skills: z
      .array(AiSkillSchema)
      .readonly()
      .default(() => []),
    budget: AiLoopBudgetSchema.default(() => AiLoopBudgetSchema.parse({})),
    settings: z.record(z.string(), z.unknown()).default(() => ({})),
    routing: AiGraphRoutingSchema.default(AiGraphRouting.Rules),
    routingModel: z.string().nullable().default(null),
    autoApprove: AiAutoApproveSchema.nullable().default(null),
    permissions: AiPermissionSettingsSchema.default(() => AiPermissionSettingsSchema.parse({})),
    onDeny: z.string().nullable().default(null),
    operations: OperationsSettingsSchema.default(() => OperationsSettingsSchema.parse({})),
    wait: AiWaitSettingsSchema.default(() => AiWaitSettingsSchema.parse({})),
  })
  .readonly();
export type AiAgentDefaults = z.infer<typeof AiAgentDefaultsSchema>;

const BASE_CONTEXT_KEYS: ReadonlySet<string> = new Set(["system", "messages", "tools", "settings"]);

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
