import { z } from "zod";

import { AiResolvedTextSettingsSchema, AiMessageSchema, AiToolSchema } from "@agent-harness/core/Authoring";
import { aiConversationIssue } from "@agent-harness/core/generation/index";
import { AiCachePointSchema } from "@agent-harness/core/Messages";

export const ModelInputSchema = z
  .strictObject({
    system: AiMessageSchema.nullable().default(null),
    messages: z.array(AiMessageSchema).min(1).readonly(),
    tools: z
      .array(AiToolSchema)
      .readonly()
      .default(() => []),
    systemCachePoint: AiCachePointSchema.optional(),
    toolsCachePoint: AiCachePointSchema.optional(),
    settings: AiResolvedTextSettingsSchema,
  })
  .superRefine((input, ctx) => {
    const reason = aiConversationIssue(input);
    if (reason !== null) {
      ctx.addIssue({ code: "custom", message: reason });
    }
  })
  .readonly();
export type ModelInput = z.infer<typeof ModelInputSchema>;
