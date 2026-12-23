
import { operationSettings } from "@agent-harness/agent";
import { MEMORY_TIMING, memoryTimingOf, OPERATIONS, type MemoryTiming } from "@agent-harness/core";
import { DEFAULT_MEMORY_LABELS, type MemoryLabelsMode, memoryLabelsMode, type SessionConfig } from "./records/Settings";
import type { SessionGraphKind } from "./graphs/Kinds";
import { memoryKindList } from "./SettingsLadder";

export type JournalPolicy = {
  readonly timelineId: string | null;
  readonly title: boolean;
  readonly summary: boolean;
  readonly turnSummary: boolean;
  readonly turnSummaryTiming: MemoryTiming;
  readonly memory: boolean;
  readonly memoryTiming: MemoryTiming;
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
    turnSummaryTiming: MEMORY_TIMING.AfterTurn,
    memory: false,
    memoryTiming: MEMORY_TIMING.AfterTurn,
    memoryKinds: null,
    maxItems: null,
    memoryLabelsMode: DEFAULT_MEMORY_LABELS,
    memoryTags: [],
    ...init,
  };
}

export function journalPolicyOf(kind: SessionGraphKind | null, config: SessionConfig, timelineId: string, projectTitle = false, child = false): JournalPolicy {
  const projects: ReadonlySet<string> = kind !== null ? new Set(kind.projects) : new Set();
  const extract = operationSettings(config.operations, OPERATIONS["memory.extract"].id);
  const turnSummary = operationSettings(config.operations, OPERATIONS["summaries.turn"].id);
  const operations = projectTitle
    ? { ...config.operations, title: { ...config.operations?.title, enabled: config.operations?.title?.enabled ?? true } }
    : config.operations;
  return newJournalPolicy({
    timelineId,
    title: (projects.has("title") || projectTitle) && operationSettings(operations, OPERATIONS["title.generate"].id).enabled,
    // A child session (sub-agent or council member) has no graph kind, but its history is still summarised: keep the separator.
    summary: projects.has("summary") || (child && kind === null),
    turnSummary: projects.has("turnSummary") && turnSummary.enabled,
    turnSummaryTiming: memoryTimingOf(turnSummary.options),
    memory: projects.has("memory") && extract.enabled,
    memoryTiming: memoryTimingOf(extract.options),
    memoryKinds: memoryKindList(config),
    maxItems: extract.options.max_items ?? null,
    memoryLabelsMode: memoryLabelsMode(config),
  });
}
