import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/** A background task begins: a call started a job (`job.started`); its handle was the call's result. */
export const TaskCreatedPayloadSchema = hookPayload(HookEvent.TaskCreated, {
  job_id: z.string().min(1),
  tool_name: z.string().min(1),
  call_id: z.string().min(1),
  state: z.string().min(1),
});
export type TaskCreatedPayload = z.infer<typeof TaskCreatedPayloadSchema>;

export const TaskCreated = {
  name: HookEvent.TaskCreated,
  group: HookGroup.SubagentsAndTasks,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [AiAgentEventKind.JobStarted], place: null },
  matcherField: "tool_name",
  modifies: { input: null, output: null },
  schema: TaskCreatedPayloadSchema,
  fromLoop: (event) =>
    event.kind === AiAgentEventKind.JobStarted
      ? { job_id: event.jobId, tool_name: event.tool, call_id: event.callId, state: event.state }
      : null,
} as const satisfies HookEventDescriptor;
