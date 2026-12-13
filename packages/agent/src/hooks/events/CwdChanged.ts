import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * The working directory changed. Reserved: never fires here.
 *
 * RESERVED: this name is accepted in configuration and never fires in this harness.
 */
export const CwdChangedPayloadSchema = hookPayload(HookEvent.CwdChanged, {
  cwd: z.string(),
});
export type CwdChangedPayload = z.infer<typeof CwdChangedPayloadSchema>;

export const CwdChanged = {
  name: HookEvent.CwdChanged,
  group: HookGroup.Environment,
  capability: HookCapability.Observe,
  status: HookStatus.Reserved,
  source: { kinds: [], place: "none: the own loop has no workspace; only a CLI harness adapter could report it" },
  matcherField: null,
  modifies: { input: null, output: null },
  schema: CwdChangedPayloadSchema,
} as const satisfies HookEventDescriptor;
