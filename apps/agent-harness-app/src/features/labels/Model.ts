import { matchesSearch } from "../settings/Collection";
export { LabelTargetKind } from "@agent-harness/protocol/Labels";

export type CatalogueLabel = { readonly id: string; readonly name: string; readonly color: string | null; readonly categoryId?: string };
export type LabelCategory = { readonly id: string; readonly name: string };
export const UNCATEGORIZED = "Uncategorized";
export type LabelAssignment = { readonly targetId: string; readonly labelId: string };
import type { LabelTargetKind } from "@agent-harness/protocol/Labels";

export const labelKeys = {
  all: ["labels"] as const,
  list: (projectId?: string) => ["labels", projectId ?? null, "list"] as const,
  assignments: (kind: LabelTargetKind, projectId?: string) => ["labels", projectId ?? null, "assignments", kind] as const,
};

export function labelsOf(targetId: string, labels: readonly CatalogueLabel[], assignments: readonly LabelAssignment[]): CatalogueLabel[] {
  const ids = new Set(assignments.filter((one) => one.targetId === targetId).map((one) => one.labelId));
  return labels.filter((one) => ids.has(one.id));
}

export function matchesLabels(targetId: string, selected: string, search: string, labels: readonly CatalogueLabel[], assignments: readonly LabelAssignment[], ...texts: string[]): boolean {
  const assigned = labelsOf(targetId, labels, assignments);
  return (selected === "" || assigned.some((one) => one.id === selected || one.categoryId === selected)) && matchesSearch(search, ...texts, ...assigned.map((one) => one.name));
}

export function labelGroups(labels: readonly CatalogueLabel[], categories: readonly LabelCategory[]) {
  const byCategory = new Map(categories.map((category) => [category.id, { ...category, labels: [] as CatalogueLabel[] }]));
  const uncategorized = { id: "", name: UNCATEGORIZED, labels: [] as CatalogueLabel[] };
  for (const label of labels) (byCategory.get(label.categoryId ?? "") ?? uncategorized).labels.push(label);
  return [...byCategory.values(), uncategorized];
}

// Picker transitions: closed -> editing (open), editing -> saving (save),
// saving -> closed (success), saving -> editing (failure), editing -> closed (cancel).
// The draft belongs to this target; refreshed assignments never overwrite it.
export function toggleLabel(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((one) => one !== id) : [...ids, id];
}
