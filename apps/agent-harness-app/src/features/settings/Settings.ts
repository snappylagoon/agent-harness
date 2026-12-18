import type { MethodResult } from "@agent-harness/client-sdk";

import { show } from "../../lib/Json";

// The pure part of the settings screen.

export type Explained = MethodResult<"config.explain">;

export const LAYER_LABEL: Readonly<Record<Explained["layer"], string>> = { code: "built-in default", file: "plugins file", type: "session type", agent: "the bound agent", session: "this session", call: "this call", unset: "not set" };

const SECRET = /secret|token|password|credential|api[._-]?key/i;

/** A value that may be a secret is never shown: the key names it. */
export const showSetting = (key: string, value: unknown): string => (SECRET.test(key) ? "(hidden)" : value === undefined ? "(not set)" : show(value));

export type ParsedSettings = { readonly ok: true; readonly value: Record<string, unknown> } | { readonly ok: false; readonly error: string };

/** The text of the settings editor as the object a session type takes: it must be a JSON object. */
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

/** The warnings of the host report that name an experimental part, and the others. */
export function splitWarnings(warnings: readonly string[]): { experimental: string[]; other: string[] } {
  return { experimental: warnings.filter((warning) => /experimental/i.test(warning)), other: warnings.filter((warning) => !/experimental/i.test(warning)) };
}

// What the memory section asks of the engine: what the model may do with labels (`operations.memory.options.labels.mode`; docs/MEMORY.md, "Labels").
// The default shown is the engine's: the model may add new labels.

export type MemoryLabelsMode = "off" | "existing" | "create";

export const MEMORY_LABELS_PATH = "operations.memory.options.labels.mode";
export const MEMORY_ENABLED_PATH = "operations.memory.enabled";
export const AUTO_RENAME_PATH = "operations.title.enabled";

// Whether a finished task goes to a reviewer agent before it closes (`delegation.review`, docs/CONFIGURATION.md). The app repeats the path and the values: it does not import the engine.
export const DELEGATION_REVIEW_PATH = "delegation.review";
export const DELEGATION_REVIEW = { off: "off", reviewer: "reviewer" } as const;

export const MEMORY_LABEL_MODES: readonly { readonly value: MemoryLabelsMode; readonly label: string; readonly help: string }[] = [
  { value: "off", label: "Do not label", help: "The model puts no tags on the facts it keeps. Each fact still gets its kind, chosen from the existing categories." },
  { value: "existing", label: "Only existing labels", help: "The model chooses tags and kinds from the labels you manage. It cannot make a new one." },
  { value: "create", label: "Allow new labels", help: "The model may also propose new labels. They join the list, and you can edit or remove them." },
];

/** The mode a stored (or merged) settings document says, else the engine's default. */
export function memoryLabelsModeOf(config: Record<string, unknown> | null | undefined): MemoryLabelsMode {
  const mode = record(record(record(record(config)["operations"])["memory"])["options"])["labels"];
  const value = record(mode)["mode"];
  return MEMORY_LABEL_MODES.some((entry) => entry.value === value) ? (value as MemoryLabelsMode) : "create";
}

/** True when a stored (or merged) settings document sends finished tasks to a reviewer; any other value, or none, is off. */
export function delegationReviewOn(config: Record<string, unknown> | null | undefined): boolean {
  return record(record(config)["delegation"])["review"] === DELEGATION_REVIEW.reviewer;
}

const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});
