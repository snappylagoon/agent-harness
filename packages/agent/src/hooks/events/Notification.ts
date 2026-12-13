import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { NotificationKind } from "../Notifications";
import { hookPayload } from "../Payload";

/**
 * Something needs a person's attention: an approval or a question is waiting, or a turn finished or failed. Derived from
 * `tool.approval_requested`, `ask.requested` and `turn.ended` (`hooks/Notifications.ts`), so a UI or a webhook can notify.
 * It carries no content and no tool arguments: the kind, a fixed title, and ids. `ref` is what an answer names (the ask),
 * `state` the turn's end, `origin_session_id` the lead's session when the turn is a sub-agent's.
 */
export const NotificationPayloadSchema = hookPayload(HookEvent.Notification, {
  kind: z.enum(NotificationKind),
  title: z.string().min(1),
  ref: z.string().min(1).nullable(),
  tool_use_id: z.string().min(1).nullable(),
  tool_name: z.string().min(1).nullable(),
  state: z.string().min(1).nullable(),
  origin_session_id: z.string().min(1).nullable(),
});
export type NotificationPayload = z.infer<typeof NotificationPayloadSchema>;

export const Notification = {
  name: HookEvent.Notification,
  group: HookGroup.UserInteraction,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: {
    kinds: [AiAgentEventKind.ToolApprovalRequested, AiAgentEventKind.AskRequested, AiAgentEventKind.TurnEnded],
    place: "derived by hooks/Notifications.ts (the bridge runs it per turn)",
  },
  matcherField: "kind",
  modifies: { input: null, output: null },
  schema: NotificationPayloadSchema,
  // derived, not read one event at a time: the bridge runs a per-turn `NotificationProjection` (it remembers the lead's session)
  fromLoop: () => null,
} as const satisfies HookEventDescriptor;
