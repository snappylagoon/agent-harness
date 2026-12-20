import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { NotificationKind } from "../Notifications";
import { hookPayload } from "../Payload";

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
  fromLoop: () => null,
} as const satisfies HookEventDescriptor;
