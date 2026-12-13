import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";
import { HookApprovalVia, HookApprovalViaSchema, OPTIONAL_TOOL_CALL_SHAPE, optionalToolCallFields } from "../Projections";

/**
 * A permission was denied, by a person, a timeout or a broken approver (`decided_by` says which). From `permission.denied`
 * (`via: permission`, the ask's id) and `tool.approval_denied` (`via: tool_approval`, no ask id: the event has none).
 */
export const PermissionDeniedPayloadSchema = hookPayload(HookEvent.PermissionDenied, {
  via: HookApprovalViaSchema,
  ask_id: z.string().nullable(),
  ...OPTIONAL_TOOL_CALL_SHAPE,
  decided_by: z.string().min(1),
  reason: z.string().min(1),
});
export type PermissionDeniedPayload = z.infer<typeof PermissionDeniedPayloadSchema>;

export const PermissionDenied = {
  name: HookEvent.PermissionDenied,
  group: HookGroup.ToolCalls,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [AiAgentEventKind.PermissionDenied, AiAgentEventKind.ToolApprovalDenied], place: null },
  matcherField: "tool_name",
  modifies: { input: null, output: null },
  schema: PermissionDeniedPayloadSchema,
  fromLoop: (event) => {
    if (event.kind === AiAgentEventKind.PermissionDenied) {
      return {
        via: HookApprovalVia.Permission,
        ask_id: event.ask.id,
        ...optionalToolCallFields(event.call),
        decided_by: event.decidedBy,
        reason: event.reason,
      };
    }
    if (event.kind === AiAgentEventKind.ToolApprovalDenied) {
      return {
        via: HookApprovalVia.ToolApproval,
        ask_id: null,
        ...optionalToolCallFields(event.call),
        decided_by: event.decidedBy,
        reason: event.reason,
      };
    }
    return null;
  },
} as const satisfies HookEventDescriptor;
