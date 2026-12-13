import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload, isoOrNull } from "../Payload";
import { HookApprovalVia, HookApprovalViaSchema, OPTIONAL_TOOL_CALL_SHAPE, optionalToolCallFields } from "../Projections";

/**
 * A call, or a capability beyond one call, needs a permission and the loop would ask a person. `via: permission` is read from `permission.requested`
 * (`capability`, `scope` and `duration` are the ask's), `via: tool_approval` is a call held for approval (`access` and `access_reason` are the tool's). The approver is the decision point: a gate here answers
 * instead of the person (`approval` asks it first, `default/nodes/ToolHooks.ts`): `allow` approves, recorded `auto:hook`; `block` denies;
 * `ask` and `defer` go on to the person. A call's ask is gated by the node (which fires the event once), so the bridge reads
 * `permission.requested` only.
 */
export const PermissionRequestPayloadSchema = hookPayload(HookEvent.PermissionRequest, {
  via: HookApprovalViaSchema,
  ask_id: z.string().nullable(),
  title: z.string().nullable(),
  ...OPTIONAL_TOOL_CALL_SHAPE,
  access: z.string().nullable(),
  access_reason: z.string().nullable(),
  capability: z.unknown(),
  scope: z.unknown(),
  duration: z.unknown(),
  deadline: z.iso.datetime().nullable(),
});
export type PermissionRequestPayload = z.infer<typeof PermissionRequestPayloadSchema>;

export const PermissionRequest = {
  name: HookEvent.PermissionRequest,
  group: HookGroup.ToolCalls,
  capability: HookCapability.GateAnswer,
  status: HookStatus.Emitted,
  source: {
    kinds: [AiAgentEventKind.PermissionRequested],
    place: "default/nodes/Approval.ts: the approver is the gate (the tool approval); the bridge reads permission.requested",
  },
  matcherField: "tool_name",
  modifies: { input: null, output: null },
  schema: PermissionRequestPayloadSchema,
  fromLoop: (event) => {
    if (event.kind === AiAgentEventKind.PermissionRequested) {
      return {
        via: HookApprovalVia.Permission,
        ask_id: event.ask.id,
        title: event.ask.title,
        ...optionalToolCallFields(event.call),
        access: null,
        access_reason: null,
        capability: event.ask.context.capability ?? null,
        scope: event.ask.context.scope ?? null,
        duration: event.ask.context.duration ?? null,
        deadline: isoOrNull(event.deadline),
      };
    }
    return null;
  },
} as const satisfies HookEventDescriptor;
