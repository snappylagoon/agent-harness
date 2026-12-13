import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/** Why the effective model changed: the wire values of `reason` on `pre_model_switch` and `post_model_switch`. */
export const ModelSwitchReason = {
  /** A write of the type's settings changed the model (the settings ladder). */
  SettingsUpdate: "settings_update",
  /** A turn resolved to another model than the session's previous turn (a call's own settings, or a changed ladder). */
  PerCall: "per_call",
  /** A fallback to another model. No fallback exists in the harness yet: the value is reserved for it. */
  Fallback: "fallback",
} as const;
export type ModelSwitchReason = (typeof ModelSwitchReason)[keyof typeof ModelSwitchReason];
export const ModelSwitchReasonSchema = z.enum(ModelSwitchReason);

/**
 * The effective model of a session type or a turn is about to change. Fired before the change is applied, only when the
 * model address really differs. `from_model` is `null` when the layer named no model before; only the model address is
 * carried, never another setting. `session_type` is the type whose settings are written, or the turn's session type;
 * `session_id` is null for a settings write (no session exists in it).
 */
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
