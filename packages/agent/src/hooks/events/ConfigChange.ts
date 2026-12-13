import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * A setting changed in a layer, or a plugin registry changed (a plugin loaded, unloaded or reloaded).
 *
 * One emission per write, outside any turn. `keys` are the dotted paths that changed, sorted, and NEVER a value: a setting can
 * hold a secret. `session`: a session's own settings (`title`, `state`, `activeTimelineId`, `labels...`), `target_id` the
 * session; `session_type`: a new settings version of a type, `target_id` the type code; `plugin_registry`: `target_id` is the
 * registry (`tools`, `models`...) and a key is `<registry>.<entry id>`, the changes of one registry coming together
 * in one emission. `session_type` is the type the change is about, null when it is none. `restored_from` is the settings version a
 * restore put back (set only by a restore, never inferred from the content), null or absent for any other write.
 */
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
