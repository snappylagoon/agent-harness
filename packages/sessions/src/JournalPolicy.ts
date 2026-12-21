
import { operationSettings } from "@agent-harness/agent";
import { OPERATIONS } from "@agent-harness/core";
import { DEFAULT_MEMORY_LABELS, type MemoryLabelsMode, memoryLabelsMode, type SessionConfig } from "./records/Settings";
import type { SessionGraphKind } from "./graphs/Kinds";
import { memoryKindList } from "./SettingsLadder";

export type JournalPolicy = {
  readonly timelineId: string | null;
  readonly title: boolean;
  readonly summary: boolean;
  readonly turnSummary: boolean;
  readonly memory: boolean;
  readonly memoryKinds: readonly string[] | null;
  readonly maxItems: number | null;
  readonly memoryLabelsMode: MemoryLabelsMode;
  readonly memoryTags: readonly string[];
};

export function newJournalPolicy(init: Partial<JournalPolicy> = {}): JournalPolicy {
  return {
    timelineId: null,
    title: false,
    summary: false,
    turnSummary: false,
    memory: false,
    memoryKinds: null,
    maxItems: null,
    memoryLabelsMode: DEFAULT_MEMORY_LABELS,
    memoryTags: [],
    ...init,
  };
}

export function journalPolicyOf(kind: SessionGraphKind | null, config: SessionConfig, timelineId: string, projectTitle = false, delegate = false): JournalPolicy {
  const projects: ReadonlySet<string> = kind !== null ? new Set(kind.projects) : new Set();
  const extract = operationSettings(config.operations, OPERATIONS["memory.extract"].id);
  const operations = projectTitle
    ? { ...config.operations, title: { ...config.operations?.title, enabled: config.operations?.title?.enabled ?? true } }
    : config.operations;
  return newJournalPolicy({
    timelineId,
    title: (projects.has("title") || projectTitle) && operationSettings(operations, OPERATIONS["title.generate"].id).enabled,
    // A delegate (sub-agent or council member) has no graph kind, but its history is still summarised: keep the separator.
    summary: projects.has("summary") || (delegate && kind === null),
    turnSummary: projects.has("turnSummary") && operationSettings(config.operations, OPERATIONS["summaries.turn"].id).enabled,
    memory: projects.has("memory") && extract.enabled,
    memoryKinds: memoryKindList(config),
    maxItems: extract.options.max_items ?? null,
    memoryLabelsMode: memoryLabelsMode(config),
  });
}
