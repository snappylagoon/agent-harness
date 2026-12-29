import type { MethodResult } from "@agent-harness/client-sdk";

import { AssignmentReviewMode } from "@agent-harness/core/AssignmentReview";
import { OPERATIONS } from "@agent-harness/core/OperationContracts";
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
export const COMPACTION_ENABLED_PATH = "operations.compaction.enabled";
export const COMPACTION_OPTIONS_PATH = "operations.compaction.options";
export const COMPACTION_MODE_PATH = `${COMPACTION_OPTIONS_PATH}.trigger_mode`;
export const COMPACTION_RATIO_PATH = `${COMPACTION_OPTIONS_PATH}.trigger_ratio`;
export const COMPACTION_TOKENS_PATH = `${COMPACTION_OPTIONS_PATH}.trigger_tokens`;
export const COMPACTION_RECENT_PATH = `${COMPACTION_OPTIONS_PATH}.recent_tokens`;
export const COMPACTION_LONG_TURN_PATH = `${COMPACTION_OPTIONS_PATH}.long_turn_tokens`;
export const COMPACTION_BLOCK_PATH = `${COMPACTION_OPTIONS_PATH}.block_max_tokens`;
export const COMPACTION_REPLAY_HISTORY_PATH = "operations.compaction.operations.context.options.replay_history";
export const TURN_SUMMARY_ENABLED_PATH = "operations.summaries.operations.turn.enabled";

export const COMPACTION_DEFAULTS = OPERATIONS["compaction.context"].optionDefaults;

/** A compaction option as stored. The operation's own value wins over the aspect's, as at run time. */
export function compactionOptionOf(config: Record<string, unknown> | null | undefined, field: string): unknown {
  const compaction = record(record(record(config)["operations"])["compaction"]);
  const own = record(record(compaction["operations"])["context"]);
  return [own["options"], compaction["options"]].map((options) => record(options)[field]).find((value) => value !== undefined && value !== null);
}

/** Compaction is on unless its own switch turns it off. */
export function compactionEnabledOf(config: Record<string, unknown> | null | undefined): boolean {
  const compaction = record(record(record(config)["operations"])["compaction"]);
  return compaction["enabled"] !== false && record(record(compaction["operations"])["context"])["enabled"] !== false;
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
