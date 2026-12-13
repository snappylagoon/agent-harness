import { z } from "zod";

import { AiRole, aiMessageText } from "@agent-harness/core";
import { AiAgentEventKind } from "../../events/Kinds";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * A message is shown to the person: the transcript gained an assistant message (`message.appended`). `model.generated` is the
 * same answer one step earlier, so it is not a second firing.
 */
export const MessageDisplayPayloadSchema = hookPayload(HookEvent.MessageDisplay, {
  message_id: z.string().min(1),
  role: z.string().min(1),
  text: z.string(),
  index: z.number().int().min(0),
  produced_by: z.string().min(1),
});
export type MessageDisplayPayload = z.infer<typeof MessageDisplayPayloadSchema>;

export const MessageDisplay = {
  name: HookEvent.MessageDisplay,
  group: HookGroup.UserInteraction,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [AiAgentEventKind.MessageAppended], place: null },
  matcherField: null,
  modifies: { input: null, output: null },
  schema: MessageDisplayPayloadSchema,
  fromLoop: (event) => {
    if (event.kind !== AiAgentEventKind.MessageAppended || event.message.role !== AiRole.ASSISTANT) {
      return null;
    }
    return {
      message_id: event.message.id,
      role: event.message.role.value,
      text: aiMessageText(event.message),
      index: event.index,
      produced_by: event.producedBy,
    };
  },
} as const satisfies HookEventDescriptor;
