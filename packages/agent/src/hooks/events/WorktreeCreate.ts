import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const WorktreeCreatePayloadSchema = hookPayload(HookEvent.WorktreeCreate, {
  path: z.string(),
  project_id: z.string().min(1),
  repo: z.string().min(1),
  branch: z.string().nullable(),
});
export type WorktreeCreatePayload = z.infer<typeof WorktreeCreatePayloadSchema>;

export const WorktreeCreate = {
  name: HookEvent.WorktreeCreate,
  group: HookGroup.Environment,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "projects workspace service (ProjectWorkspaceService.create): a task folder worktree was created" },
  matcherField: null,
  modifies: { input: null, output: null },
  schema: WorktreeCreatePayloadSchema,
} as const satisfies HookEventDescriptor;
