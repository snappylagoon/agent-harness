import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { AiToolCallState } from "../../tools/Call";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";
import { TOOL_CALL_SHAPE, toolCallFields } from "../Projections";

/**
 * A tool call failed: `tool.result` whose call ended `failed`. A denied call is `permission_denied`, a canceled one is not a
 * tool failure; `tool.repair_requested` is the loop's answer to a failure, not a second firing.
 */
export const PostToolUseFailurePayloadSchema = hookPayload(HookEvent.PostToolUseFailure, {
  ...TOOL_CALL_SHAPE,
  attempt: z.number().int().min(1),
  error: z.strictObject({ kind: z.string(), code: z.string(), message: z.string(), retryable: z.boolean() }),
  /** The closing reason, when the closing step wrote it. */
  why: z.string().nullable(),
});
export type PostToolUseFailurePayload = z.infer<typeof PostToolUseFailurePayloadSchema>;

export const PostToolUseFailure = {
  name: HookEvent.PostToolUseFailure,
  group: HookGroup.ToolCalls,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [AiAgentEventKind.ToolResult], place: null },
  matcherField: "tool_name",
  modifies: { input: null, output: null },
  schema: PostToolUseFailurePayloadSchema,
  fromLoop: (event) => {
    if (event.kind !== AiAgentEventKind.ToolResult || event.call.state !== AiToolCallState.Failed || event.call.error === null) {
      return null;
    }
    const { kind, code, message, retryable } = event.call.error;
    return { ...toolCallFields(event.call), attempt: event.call.attempt, error: { kind, code, message, retryable }, why: event.why };
  },
} as const satisfies HookEventDescriptor;
