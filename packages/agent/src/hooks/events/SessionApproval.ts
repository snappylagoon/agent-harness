import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const SessionApprovalPayloadSchema = hookPayload(HookEvent.SessionApproval, {
  ask_id: z.string().min(1),
  session_type: z.string(),
  tool_name: z.string().min(1).nullable(),
});

export const SessionApproval = {
  name: HookEvent.SessionApproval,
  group: HookGroup.Session,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "sessions: the turn journal commits an approval request" },
  matcherField: "session_type",
  modifies: { input: null, output: null },
  schema: SessionApprovalPayloadSchema,
} as const satisfies HookEventDescriptor;
