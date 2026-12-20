import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const SetupPayloadSchema = hookPayload(HookEvent.Setup, {
  phase: z.enum(["created", "started"]),
  storage: z.string().min(1),
  seams: z.array(z.string()),
  embedding: z.boolean(),
  loops: z.array(z.string()),
});
export type SetupPayload = z.infer<typeof SetupPayloadSchema>;

export const Setup = {
  name: HookEvent.Setup,
  group: HookGroup.Session,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "host: the end of createHost (created) and the first start() (started)" },
  matcherField: null,
  modifies: { input: null, output: null },
  schema: SetupPayloadSchema,
} as const satisfies HookEventDescriptor;
