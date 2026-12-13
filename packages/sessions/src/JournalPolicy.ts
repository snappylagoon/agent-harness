/** What a turn's journal keeps of the records its graph makes (`Journal.ts` re-exports it). */

import { operationSettings } from "@agent-harness/agent";
import { OPERATIONS } from "@agent-harness/core";
import { DEFAULT_MEMORY_LABELS, type MemoryLabelsMode, memoryLabelsMode, type SessionConfig } from "./records/Settings";
import type { SessionGraphKind } from "./graphs/Kinds";
import { memoryKindList } from "./SettingsLadder";

/**
 * What a turn's journal keeps of the records its graph makes: nothing, unless the session graph's kind projects it and the
 * settings switch it on (a title and memory are off until `enabled`).
 */
export type JournalPolicy = {
  /** The branch the turn runs on: where a summary is written. */
  readonly timelineId: string | null;
  readonly title: boolean;
  readonly summary: boolean;
  /** Keep the turn's own summary (`AiTurnSummarized`), for search (`summaries.turn` enabled). */
  readonly turnSummary: boolean;
  readonly memory: boolean;
  /** The closed list of kinds (`operations.memory.options.kinds`); null: the label registry's categories. */
  readonly memoryKinds: readonly string[] | null;
  readonly maxItems: number | null;
  /** What the model may do with labels (`operations.memory.options.labels.mode`). */
  readonly memoryLabelsMode: MemoryLabelsMode;
  /**
   * The tags every fact the turn extracts carries, beside the model's: a coding turn's workspace repositories
   * (`workspaceTags`, `repo:owner/name`), from the turn's request, never from a model.
   */
  readonly memoryTags: readonly string[];
};

/** A `JournalPolicy` (the Python `JournalPolicy(...)`): every field left out keeps nothing. */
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

/** The policy of a turn: what its graph kind projects, switched on by the settings. */
export function journalPolicyOf(kind: SessionGraphKind | null, config: SessionConfig, timelineId: string): JournalPolicy {
  const projects: ReadonlySet<string> = kind !== null ? new Set(kind.projects) : new Set();
  const extract = operationSettings(config.operations, OPERATIONS["memory.extract"].id);
  return newJournalPolicy({
    timelineId,
    title: projects.has("title") && operationSettings(config.operations, OPERATIONS["title.generate"].id).enabled,
    summary: projects.has("summary"),
    turnSummary: projects.has("turnSummary") && operationSettings(config.operations, OPERATIONS["summaries.turn"].id).enabled,
    memory: projects.has("memory") && extract.enabled,
    memoryKinds: memoryKindList(config),
    maxItems: extract.options.max_items ?? null,
    memoryLabelsMode: memoryLabelsMode(config),
  });
}
