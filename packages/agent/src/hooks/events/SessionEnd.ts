import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const SessionEndPayloadSchema = hookPayload(HookEvent.SessionEnd, {
  reason: z.enum(["closed", "deleted"]),
  session_type: z.string(),
  owner_id: z.string().nullable().optional(),
  from_state: z.string(),
  to_state: z.string().nullable(),
});
export type SessionEndPayload = z.infer<typeof SessionEndPayloadSchema>;

export const SessionEnd = {
  name: HookEvent.SessionEnd,
  group: HookGroup.Session,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "sessions: updateSession to closed, deleteSession" },
  matcherField: "session_type",
  modifies: { input: null, output: null },
  schema: SessionEndPayloadSchema,
} as const satisfies HookEventDescriptor;
