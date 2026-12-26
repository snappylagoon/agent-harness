import type { MethodResult } from "@agent-harness/client-sdk";

import { AssignmentReviewMode } from "@agent-harness/core/AssignmentReview";
import { APPLY_CHECKPOINTS } from "@agent-harness/core/operations/Options";
import { show } from "../../lib/Json";


export type Explained = MethodResult<"config.explain">;

export const LAYER_LABEL: Readonly<Record<Explained["layer"], string>> = { code: "built-in default", file: "plugins file", type: "session type", agent: "the bound agent", session: "this session", call: "this call", unset: "not set" };

const SECRET = /secret|token|password|credential|api[._-]?key/i;

export const showSetting = (key: string, value: unknown): string => (SECRET.test(key) ? "(hidden)" : value === undefined ? "(not set)" : show(value));

export type ParsedSettings = { readonly ok: true; readonly value: Record<string, unknown> } | { readonly ok: false; readonly error: string };

export function parseSettings(text: string): ParsedSettings {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Not JSON" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, error: "Settings must be a JSON object" };
  }
  return { ok: true, value: value as Record<string, unknown> };
}

export function splitWarnings(warnings: readonly string[]): { experimental: string[]; other: string[] } {
  return { experimental: warnings.filter((warning) => /experimental/i.test(warning)), other: warnings.filter((warning) => !/experimental/i.test(warning)) };
}


export type MemoryLabelsMode = "off" | "existing" | "create";

export const MEMORY_LABELS_PATH = "operations.memory.options.labels.mode";
export const MEMORY_ENABLED_PATH = "operations.memory.enabled";
export const AUTO_RENAME_PATH = "operations.title.enabled";
export const SUMMARIES_ENABLED_PATH = "operations.summaries.enabled";
export const COMPACTION_ENABLED_PATH = "operations.summaries.operations.session.enabled";
export const COMPACTION_OPTIONS_PATH = "operations.compaction.options";
export const COMPACTION_OVER_TOKENS_PATH = `${COMPACTION_OPTIONS_PATH}.summarize_over_tokens`;
export const COMPACTION_KEEP_BATCHES_PATH = `${COMPACTION_OPTIONS_PATH}.keep_recent_batches`;
export const COMPACTION_OVER_RATIO_PATH = `${COMPACTION_OPTIONS_PATH}.over_ratio`;
export const COMPACTION_KEEP_TURNS_PATH = `${COMPACTION_OPTIONS_PATH}.keep_recent_turns`;
export const COMPACTION_APPLY_CHECKPOINTS_PATH = `${COMPACTION_OPTIONS_PATH}.apply_checkpoints`;
export const TURN_SUMMARY_ENABLED_PATH = "operations.summaries.operations.turn.enabled";

export const DEFAULT_COMPACTION_OVER_RATIO = 0.7;
export const DEFAULT_COMPACTION_APPLY_CHECKPOINTS = APPLY_CHECKPOINTS.OnThreshold;
export const DEFAULT_COMPACTION_KEEP_TURNS = 2;
export const DEFAULT_COMPACTION_KEEP_BATCHES = 3;

/** A compaction option as stored: under compaction, or, in older settings, under the session summary (the aspect options, then the session override). The new key wins. */
export function compactionOptionOf(config: Record<string, unknown> | null | undefined, field: string): unknown {
  const operations = record(record(config)["operations"]);
  const summaries = record(operations["summaries"]);
  const own = record(record(record(operations["compaction"])["operations"])["context"]);
  const candidates = [record(operations["compaction"])["options"], own["options"], summaries["options"], record(record(summaries["operations"])["session"])["options"]];
  return candidates.map((options) => record(options)[field]).find((value) => value !== undefined && value !== null);
}

/** Compaction is its own switch: the summaries master switch can turn it off, but its own value decides when the master is on or unset. */
export function compactionEnabledOf(config: Record<string, unknown> | null | undefined): boolean {
  const summaries = record(record(record(config)["operations"])["summaries"]);
  if (summaries["enabled"] === false) return false;
  const own = record(record(summaries["operations"])["session"])["enabled"];
  return typeof own === "boolean" ? own : summaries["enabled"] === true;
}

export const ASSIGNMENT_REVIEW_PATH = "assignment.review";

export const MEMORY_LABEL_MODES: readonly { readonly value: MemoryLabelsMode; readonly label: string; readonly help: string }[] = [
  { value: "off", label: "Do not label", help: "The model puts no tags on the facts it keeps. Each fact still gets its kind, chosen from the existing categories." },
  { value: "existing", label: "Only existing labels", help: "The model chooses tags and kinds from the labels you manage. It cannot make a new one." },
  { value: "create", label: "Allow new labels", help: "The model may also propose new labels. They join the list, and you can edit or remove them." },
];

export function memoryLabelsModeOf(config: Record<string, unknown> | null | undefined): MemoryLabelsMode {
  const mode = record(record(record(record(config)["operations"])["memory"])["options"])["labels"];
  const value = record(mode)["mode"];
  return MEMORY_LABEL_MODES.some((entry) => entry.value === value) ? (value as MemoryLabelsMode) : "create";
}

export function assignmentReviewOn(config: Record<string, unknown> | null | undefined): boolean {
  const current = record(record(config)["assignment"])["review"];
  const legacy = record(record(config)["delegation"])["review"];
  return (current ?? legacy) === AssignmentReviewMode.Reviewer;
}

const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});
