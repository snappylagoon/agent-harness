import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const SubagentEndPayloadSchema = hookPayload(HookEvent.SubagentEnd, {
  agent_name: z.string().min(1),
  child_session_id: z.string().min(1),
  parent_session_id: z.string().min(1),
  job_id: z.string().min(1).nullable(),
  status: z.string().min(1),
});

export const SubagentEnd = {
  name: HookEvent.SubagentEnd,
  group: HookGroup.SubagentsAndTasks,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "sessions: a foreground delegate ended or a child job's parent delivery was recorded" },
  matcherField: "agent_name",
  modifies: { input: null, output: null },
  schema: SubagentEndPayloadSchema,
} as const satisfies HookEventDescriptor;
