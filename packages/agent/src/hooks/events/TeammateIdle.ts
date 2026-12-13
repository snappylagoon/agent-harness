import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * A member of an agent team goes idle. Reserved: never fires here; the name is accepted so a hook file written for another
 * harness still loads.
 *
 * RESERVED: this name is accepted in configuration and never fires in this harness.
 */
export const TeammateIdlePayloadSchema = hookPayload(HookEvent.TeammateIdle, {
  teammate: z.string().min(1),
});
export type TeammateIdlePayload = z.infer<typeof TeammateIdlePayloadSchema>;

export const TeammateIdle = {
  name: HookEvent.TeammateIdle,
  group: HookGroup.SubagentsAndTasks,
  capability: HookCapability.Observe,
  status: HookStatus.Reserved,
  source: { kinds: [], place: "none: there is no team concept in this harness" },
  matcherField: null,
  modifies: { input: null, output: null },
  schema: TeammateIdlePayloadSchema,
} as const satisfies HookEventDescriptor;
