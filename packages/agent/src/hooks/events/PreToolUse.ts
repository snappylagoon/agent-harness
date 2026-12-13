import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";
import { TOOL_CALL_SHAPE } from "../Projections";
import { AiPermissionSettingsSchema } from "../../tools/Permissions";

/**
 * Before a tool call runs, after the model requested it. The gate may block, modify the input, or ask.
 *
 * Fired by the `approval` node, the first to see a call, before the approver and before anything runs (`default/nodes/ToolHooks.ts`).
 * `block` ends the call with `hook_blocked` and the reason; `modify` gives the call a new input, checked against the tool's
 * schema (one that does not fit is a block); `ask` forces the approval route; `allow` goes on to the approver, never past it.
 * `access` is the tool's access level.
 */
export const PreToolUsePayloadSchema = hookPayload(HookEvent.PreToolUse, {
  ...TOOL_CALL_SHAPE,
  step: z.number().int(),
  access: z.string().nullable(),
  permissions: AiPermissionSettingsSchema.nullable().optional(),
});
export type PreToolUsePayload = z.infer<typeof PreToolUsePayloadSchema>;

export const PreToolUse = {
  name: HookEvent.PreToolUse,
  group: HookGroup.ToolCalls,
  capability: HookCapability.GateModify,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "default/nodes/Approval.ts: the first gate on a call, before the approver (default/nodes/ToolHooks.ts)" },
  matcherField: "tool_name",
  modifies: { input: "tool_input", output: null },
  schema: PreToolUsePayloadSchema,
} as const satisfies HookEventDescriptor;
