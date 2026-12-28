import { PluginCapability } from "@agent-harness/plugin-sdk";


export const SamplePlugin = {
  Name: "capability-sample",
  ProbeName: "capability-sample-probe",
} as const;

export const SampleIds = {
  Hook: "acme_scrub",
  HookMatcher: "sample_*",
  TurnTools: "notes",
  Tool: "sample_note",
  Collection: "sample-notes",
  Counter: "scrub-stats",
} as const;

export const SampleEvent = {
  NoteAdded: "plugin.capability-sample.note_added",
  Changed: "plugin.capability-sample.changed",
  Pattern: "plugin.capability-sample.*",
} as const;

export const SampleSecret = {
  Prefix: "acme_tok_",
  Pattern: /acme_tok_[A-Za-z0-9]{16,}/g,
  Replacement: "[secret:plugin:capability-sample]",
} as const;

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
