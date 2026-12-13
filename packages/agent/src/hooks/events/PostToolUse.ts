import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";
import { TOOL_CALL_SHAPE } from "../Projections";

/**
 * A tool finished successfully. The gate may modify the output, block it, or add context.
 *
 * Fired by `run tools` on a successful result, after the runtime's redaction (a hook never sees what the redactor scrubbed) and
 * before the result enters the context. `modify` replaces the output (the original stays on the hook's record), `block`
 * replaces it by the refusal with `hook_blocked`, `additional_context` follows it as a separate note.
 */
export const PostToolUsePayloadSchema = hookPayload(HookEvent.PostToolUse, {
  ...TOOL_CALL_SHAPE,
  tool_response: z.unknown(),
});
export type PostToolUsePayload = z.infer<typeof PostToolUsePayloadSchema>;

export const PostToolUse = {
  name: HookEvent.PostToolUse,
  group: HookGroup.ToolCalls,
  capability: HookCapability.GateModify,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "default/nodes/RunTools.ts: after the redaction, before the result enters the context (default/nodes/ToolHooks.ts)" },
  matcherField: "tool_name",
  modifies: { input: null, output: "tool_response" },
  schema: PostToolUsePayloadSchema,
} as const satisfies HookEventDescriptor;
