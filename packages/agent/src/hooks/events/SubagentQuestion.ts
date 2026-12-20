import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const SubagentQuestionPayloadSchema = hookPayload(HookEvent.SubagentQuestion, {
  agent_name: z.string().min(1),
  child_session_id: z.string().min(1),
  parent_session_id: z.string().min(1),
  job_id: z.string().nullable(),
  question_chars: z.number().int().nonnegative(),
});

export const SubagentQuestion = {
  name: HookEvent.SubagentQuestion,
  group: HookGroup.SubagentsAndTasks,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "sessions: a child question was committed to its parent" },
  matcherField: "agent_name",
  modifies: { input: null, output: null },
  schema: SubagentQuestionPayloadSchema,
} as const satisfies HookEventDescriptor;
