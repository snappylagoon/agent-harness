import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const ConfigChangePayloadSchema = hookPayload(HookEvent.ConfigChange, {
  layer: z.enum(["session", "session_type", "deployment", "plugin_registry"]),
  target_id: z.string().min(1),
  keys: z.array(z.string().min(1)).min(1),
  session_type: z.string().nullable(),
  restored_from: z.number().int().min(1).nullable().optional(),
});
export type ConfigChangePayload = z.infer<typeof ConfigChangePayloadSchema>;

export const ConfigChange = {
  name: HookEvent.ConfigChange,
  group: HookGroup.Environment,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "sessions: updateSession, updateSessionTypeSettings; host: the kernel's registry/changed" },
  matcherField: "layer",
  modifies: { input: null, output: null },
  schema: ConfigChangePayloadSchema,
} as const satisfies HookEventDescriptor;
