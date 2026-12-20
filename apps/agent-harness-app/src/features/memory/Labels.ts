import type { MethodResult } from "@agent-harness/client-sdk";

import type { MemoryLabelsMode } from "../settings/Settings";


export type Label = MethodResult<"memory.labels.list">["items"][number];

export const PURPOSE_LABEL: Readonly<Record<Label["purpose"], string>> = { category: "Category and tag", tag: "Tag" };
export const LABEL_ORIGIN: Readonly<Record<Label["origin"], string>> = { seed: "Built in", user: "Added by you", model: "Proposed by the model" };

export function sortLabels(labels: readonly Label[]): Label[] {
  return [...labels].sort((a, b) => Number(b.system) - Number(a.system) || a.name.localeCompare(b.name));
}

export const categoriesOf = (labels: readonly Label[]): Label[] => sortLabels(labels).filter((label) => label.purpose === "category");

export const mayCreateLabels = (mode: MemoryLabelsMode): boolean => mode === "create";
