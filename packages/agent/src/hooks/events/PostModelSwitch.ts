import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";
import { ModelSwitchReasonSchema } from "./PreModelSwitch";

/**
 * The effective model changed (the same change `pre_model_switch` announced, after it was applied). `offering_id` is the
 * `<provider>:<model>` address the catalogue resolved `to_model` to (null when it does not resolve) and `price_known`
 * whether that offering has a price, so a call to it is billed. Only the model address is carried, never another setting.
 */
export const PostModelSwitchPayloadSchema = hookPayload(HookEvent.PostModelSwitch, {
  from_model: z.string().nullable(),
  to_model: z.string().min(1),
  reason: ModelSwitchReasonSchema,
  session_type: z.string().nullable(),
  offering_id: z.string().min(1).nullable(),
  price_known: z.boolean(),
});
export type PostModelSwitchPayload = z.infer<typeof PostModelSwitchPayloadSchema>;

export const PostModelSwitch = {
  name: HookEvent.PostModelSwitch,
  group: HookGroup.Models,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "sessions: updateSessionTypeSettings (a model set by the settings write) and the turn run (a turn's model differing from the previous turn's)" },
  matcherField: "to_model",
  modifies: { input: null, output: null },
  schema: PostModelSwitchPayloadSchema,
} as const satisfies HookEventDescriptor;
