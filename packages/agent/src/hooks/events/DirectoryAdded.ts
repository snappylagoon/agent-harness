import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * A directory was added to the workspace. Reserved: never fires here.
 *
 * RESERVED: this name is accepted in configuration and never fires in this harness.
 */
export const DirectoryAddedPayloadSchema = hookPayload(HookEvent.DirectoryAdded, {
  directory: z.string(),
});
export type DirectoryAddedPayload = z.infer<typeof DirectoryAddedPayloadSchema>;

export const DirectoryAdded = {
  name: HookEvent.DirectoryAdded,
  group: HookGroup.Environment,
  capability: HookCapability.Observe,
  status: HookStatus.Reserved,
  source: { kinds: [], place: "none: the own loop has no workspace; only a CLI harness adapter could report it" },
  matcherField: null,
  modifies: { input: null, output: null },
  schema: DirectoryAddedPayloadSchema,
} as const satisfies HookEventDescriptor;
