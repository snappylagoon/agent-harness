import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * A person's message arrives through `sendMessage` (and a steer, which is a message), before it is stored as a request or sent
 * to a model. Outside any turn: `turn_id` and `seq` are null.
 *
 * `prompt` is the text parts of the message, after the host's screen and the secrets redactor. A file part is never read
 * here: `attachments` lists each one's name and media type, never its bytes or its address. The gate may:
 * - `block`: the send is refused (`SessionRefused`, code `hook_blocked`, the reason);
 * - `ask`: there is no person route at this point of the send path, so it is a `block` whose reason says approval is needed;
 * - `modified_input` (a string): replaces the text of the message; the original stays in the `hook.*` record;
 * - `additional_context`: added after the prompt as one more text part, `[context from hook <id>]` first.
 *
 * `matcher` is matched against the session's type.
 */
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
