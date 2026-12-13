import type { MethodResult } from "@agent-harness/client-sdk";

import type { MemoryLabelsMode } from "../settings/Settings";

// The pure part of the labels manager (docs/MEMORY.md, "Labels"): the registry of the labels a fact may carry as its kind (a category) or as a tag.

export type Label = MethodResult<"memory.labels.list">["items"][number];

export const PURPOSE_LABEL: Readonly<Record<Label["purpose"], string>> = { category: "Category and tag", tag: "Tag" };
export const LABEL_ORIGIN: Readonly<Record<Label["origin"], string>> = { seed: "Built in", user: "Added by you", model: "Proposed by the model" };

/** System labels first (they cannot go), then the rest by name. */
export function sortLabels(labels: readonly Label[]): Label[] {
  return [...labels].sort((a, b) => Number(b.system) - Number(a.system) || a.name.localeCompare(b.name));
}

/** The labels a fact's kind may be. */
export const categoriesOf = (labels: readonly Label[]): Label[] => sortLabels(labels).filter((label) => label.purpose === "category");

/** Whether a person may type a label that is not in the registry yet: only where the session lets new labels in. */
export const mayCreateLabels = (mode: MemoryLabelsMode): boolean => mode === "create";
