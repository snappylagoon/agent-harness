import { z } from "zod";

import { AiResolvedTextSettingsSchema, AiMessageSchema, AiToolSchema } from "@agent-harness/core";
import { aiConversationIssue } from "@agent-harness/core/generation/index";
import { AiCachePointSchema } from "@agent-harness/core/Messages";

/**
 * `ModelInput`: what one model call is made of, in the stored form: the system message, the transcript's messages (a stored
 * file still a reference), the tools, the two cache boundaries and the settings. It is the loop's own value, held to core's
 * rules for a conversation (`aiConversationIssue`); `callModel` (`engine/ModelCall.ts`) turns it into a `ChatRequest`
 * (`toChatRequest`) after the stored files are resolved, so the request the provider sees is built in one place. It is also
 * what `model.requested` records: the references, never the bytes.
 */
export const ModelInputSchema = z
  .strictObject({
    system: AiMessageSchema.nullable().default(null),
    messages: z.array(AiMessageSchema).min(1).readonly(),
    tools: z
      .array(AiToolSchema)
      .readonly()
      .default(() => []),
    // A cache boundary after the system block; set only for a model that takes cache points (`engine/Caching`).
    systemCachePoint: AiCachePointSchema.optional(),
    // A cache boundary after the last tool; set only for a model that takes cache points there (`engine/Caching`).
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
