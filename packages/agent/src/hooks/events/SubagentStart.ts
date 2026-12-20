import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const SubagentStartPayloadSchema = hookPayload(HookEvent.SubagentStart, {
  agent_name: z.string().min(1),
  child_session_id: z.string().min(1),
  child_turn_id: z.string().min(1),
  parent_session_id: z.string().min(1),
  parent_turn_id: z.string().min(1),
  parent_call_id: z.string().min(1),
  task_chars: z.number().int().min(0),
  max_steps: z.number().int().min(1).optional(),
  max_seconds: z.number().min(0).optional(),
});
export type SubagentStartPayload = z.infer<typeof SubagentStartPayloadSchema>;

export const SubagentStart = {
  name: HookEvent.SubagentStart,
  group: HookGroup.SubagentsAndTasks,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "sessions: the delegate runner, once the child session and its turn exist, before the child runs" },
  matcherField: "agent_name",
  modifies: { input: null, output: null },
  schema: SubagentStartPayloadSchema,
} as const satisfies HookEventDescriptor;
