import { PluginCapability } from "@agent-harness/kernel";

/** The one home of every string of the capability sample plugin. */

export const SamplePlugin = {
  /** The plugin name and its row id. */
  Name: "capability-sample",
  /** The probe plugin: declares only `hooks_observe`. */
  ProbeName: "capability-sample-probe",
} as const;

export const SampleIds = {
  /** The `post_tool_use` gate hook id. */
  Hook: "acme_scrub",
  /** The matcher of the gate hook: narrow, so the 50-per-turn plugin budget and the breaker only see the sample's own tools. */
  HookMatcher: "sample_*",
  /** The turn-tools entry id. */
  TurnTools: "notes",
  /** The tool name. */
  Tool: "sample_note",
  /** The data collection name. */
  Collection: "sample-notes",
  /** The counter record id of scrubbed hits (scope `user`). */
  Counter: "scrub-stats",
} as const;

/** The plugin event types. Three segments; the pattern covers both. */
export const SampleEvent = {
  NoteAdded: "plugin.capability-sample.note_added",
  Changed: "plugin.capability-sample.changed",
  Pattern: "plugin.capability-sample.*",
} as const;

/** The secret shape that core does not know: `acme_tok_` then 16 or more letters and digits. */
export const SampleSecret = {
  Prefix: "acme_tok_",
  Pattern: /acme_tok_[A-Za-z0-9]{16,}/g,
  Replacement: "[secret:plugin:capability-sample]",
} as const;

/** The capabilities each plugin declares (a bundled plugin with the field has exactly these). */
export const SampleCapability = {
  HooksGate: PluginCapability.HooksGate,
  TurnTools: PluginCapability.TurnTools,
  EventsPublish: PluginCapability.EventsPublish,
  EventsSubscribe: `${PluginCapability.EventsSubscribe}:${SampleEvent.Pattern}`,
  HooksObserve: PluginCapability.HooksObserve,
} as const;

export const SAMPLE_CAPABILITIES = [
  SampleCapability.HooksGate,
  SampleCapability.TurnTools,
  SampleCapability.EventsPublish,
  SampleCapability.EventsSubscribe,
] as const;

export const PROBE_CAPABILITIES = [SampleCapability.HooksObserve] as const;
