import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const SessionStartPayloadSchema = hookPayload(HookEvent.SessionStart, {
  source: z.enum(["create", "resume", "branch"]),
  agent_id: z.string().min(1),
  session_type: z.string(),
  owner_id: z.string(),
  trigger: z.string(),
  session_source: z.string().nullable(),
  labels: z.record(z.string(), z.string()),
  parent_session_id: z.string().nullable(),
  parent_turn_id: z.string().nullable(),
});
export type SessionStartPayload = z.infer<typeof SessionStartPayloadSchema>;

export const SessionStart = {
  name: HookEvent.SessionStart,
  group: HookGroup.Session,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "sessions: session.created on a session's first turn; resume and branch are pending" },
  matcherField: "session_type",
  modifies: { input: null, output: null },
  schema: SessionStartPayloadSchema,
} as const satisfies HookEventDescriptor;
