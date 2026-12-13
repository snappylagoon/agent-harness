import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * A background task settled while its turn still ran (`job.settled`); `state` is its terminal state. A job that ends after
 * its turn did is not announced by the loop, so it does not fire this.
 */
export const TaskCompletedPayloadSchema = hookPayload(HookEvent.TaskCompleted, {
  job_id: z.string().min(1),
  tool_name: z.string().min(1),
  call_id: z.string().min(1),
  state: z.string().min(1),
});
export type TaskCompletedPayload = z.infer<typeof TaskCompletedPayloadSchema>;

export const TaskCompleted = {
  name: HookEvent.TaskCompleted,
  group: HookGroup.SubagentsAndTasks,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [AiAgentEventKind.JobSettled], place: null },
  matcherField: "tool_name",
  modifies: { input: null, output: null },
  schema: TaskCompletedPayloadSchema,
  fromLoop: (event) =>
    event.kind === AiAgentEventKind.JobSettled
      ? { job_id: event.jobId, tool_name: event.tool, call_id: event.callId, state: event.state }
      : null,
} as const satisfies HookEventDescriptor;
