import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const ModelSwitchReason = {
  SettingsUpdate: "settings_update",
  PerCall: "per_call",
  Fallback: "fallback",
} as const;
export type ModelSwitchReason = (typeof ModelSwitchReason)[keyof typeof ModelSwitchReason];
export const ModelSwitchReasonSchema = z.enum(ModelSwitchReason);

export const PreModelSwitchPayloadSchema = hookPayload(HookEvent.PreModelSwitch, {
  from_model: z.string().nullable(),
  to_model: z.string().min(1),
  reason: ModelSwitchReasonSchema,
  session_type: z.string().nullable(),
});
export type PreModelSwitchPayload = z.infer<typeof PreModelSwitchPayloadSchema>;

export const PreModelSwitch = {
  name: HookEvent.PreModelSwitch,
  group: HookGroup.Models,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "sessions: updateSessionTypeSettings (a model set by the settings write) and the turn run (a turn's model differing from the previous turn's)" },
  matcherField: "to_model",
  modifies: { input: null, output: null },
  schema: PreModelSwitchPayloadSchema,
} as const satisfies HookEventDescriptor;
