import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * A task folder worktree was removed.
 *
 * Emitted from the projects workspace service, outside any session and turn (`session_id`, `turn_id` and `seq` are null), once
 * per worktree. The payload names the project, the repo, the branch and the path of the worktree.
 */
export const WorktreeRemovePayloadSchema = hookPayload(HookEvent.WorktreeRemove, {
  path: z.string(),
  project_id: z.string().min(1),
  repo: z.string().min(1),
  branch: z.string().nullable(),
});
export type WorktreeRemovePayload = z.infer<typeof WorktreeRemovePayloadSchema>;

export const WorktreeRemove = {
  name: HookEvent.WorktreeRemove,
  group: HookGroup.Environment,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "projects workspace service (ProjectWorkspaceService.remove): a task folder worktree was removed" },
  matcherField: null,
  modifies: { input: null, output: null },
  schema: WorktreeRemovePayloadSchema,
} as const satisfies HookEventDescriptor;
