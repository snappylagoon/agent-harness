import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const SubagentStopPayloadSchema = hookPayload(HookEvent.SubagentStop, {
  agent_name: z.string().min(1),
  child_session_id: z.string().nullable(),
  parent_session_id: z.string().min(1),
  parent_turn_id: z.string().nullable(),
  step: z.number().int(),
  stop_reason: z.string().nullable(),
  continues: z.number().int().min(0),
  answer_text: z.string().nullable(),
});
export type SubagentStopPayload = z.infer<typeof SubagentStopPayloadSchema>;

export const SubagentStop = {
  name: HookEvent.SubagentStop,
  group: HookGroup.SubagentsAndTasks,
  capability: HookCapability.GateBlock,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "default/nodes/ExitGuard.ts: the exit_guard node of a delegate's turn (a child session), in place of stop" },
  matcherField: "agent_name",
  modifies: { input: null, output: null },
  schema: SubagentStopPayloadSchema,
} as const satisfies HookEventDescriptor;
