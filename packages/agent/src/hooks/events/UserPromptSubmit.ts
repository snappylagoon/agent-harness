import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const UserPromptSubmitPayloadSchema = hookPayload(HookEvent.UserPromptSubmit, {
  prompt: z.string(),
  author_id: z.string().nullable(),
  session_type: z.string(),
  attachments: z.array(z.strictObject({ name: z.string().nullable(), media_type: z.string() })),
});
export type UserPromptSubmitPayload = z.infer<typeof UserPromptSubmitPayloadSchema>;

export const UserPromptSubmit = {
  name: HookEvent.UserPromptSubmit,
  group: HookGroup.PromptAndTurn,
  capability: HookCapability.GateModify,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "sessions: sendMessage and steerMessage, before the message is stored as a request (a pre-store gate)" },
  matcherField: "session_type",
  modifies: { input: "prompt", output: null },
  schema: UserPromptSubmitPayloadSchema,
} as const satisfies HookEventDescriptor;
