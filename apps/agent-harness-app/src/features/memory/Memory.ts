import type { MethodResult } from "@agent-harness/client-sdk";

// The pure part of the memory browser.

export type Fact = MethodResult<"memory.facts.list">["items"][number];

export const ORIGIN_LABEL: Readonly<Record<Fact["origin"], string>> = { extracted: "remembered automatically", manual: "added by you", edited: "edited by you" };

/** A fact that still stands can be edited; a superseded one is history. */
export const isCurrent = (fact: Fact): boolean => fact.supersededBy === null;

/** Current facts first (newest first), then superseded ones. */
export function orderFacts(facts: readonly Fact[]): Fact[] {
  return [...facts].sort((a, b) => Number(isCurrent(b)) - Number(isCurrent(a)) || (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

export type FactSort = { readonly key: "fact" | "kind" | "added"; readonly dir: "asc" | "desc" };

/** The facts whose statement, kind or a tag contains the text (case-insensitive); an empty text keeps all. */
export function filterFacts(facts: readonly Fact[], text: string): Fact[] {
  const needle = text.trim().toLowerCase();
  return needle === "" ? [...facts] : facts.filter((fact) => [fact.statement, fact.kind, ...fact.tags].some((part) => part.toLowerCase().includes(needle)));
}

/** The table's order: the default (current first, newest first) when `sort` is null, else the chosen column; a column keeps the default order among equals. */
export function sortFacts(facts: readonly Fact[], sort: FactSort | null): Fact[] {
  const base = orderFacts(facts);
  if (sort === null) {
    return base;
  }
  const value = (fact: Fact): string => (sort.key === "fact" ? fact.statement.toLowerCase() : sort.key === "kind" ? fact.kind : (fact.createdAt ?? ""));
  const sign = sort.dir === "asc" ? 1 : -1;
  return base.sort((a, b) => sign * value(a).localeCompare(value(b)));
}

/** Tags typed as `a, b` back to a list: trimmed, no empties, no duplicates. */
export const parseTags = (text: string): string[] => [...new Set(text.split(",").map((tag) => tag.trim()).filter((tag) => tag !== ""))];
