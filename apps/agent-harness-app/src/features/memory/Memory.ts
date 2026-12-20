import type { MethodResult } from "@agent-harness/client-sdk";


export type Fact = MethodResult<"memory.facts.list">["items"][number];

export const ORIGIN_LABEL: Readonly<Record<Fact["origin"], string>> = { extracted: "remembered automatically", manual: "added by you", edited: "edited by you" };

export const isCurrent = (fact: Fact): boolean => fact.supersededBy === null;

export function orderFacts(facts: readonly Fact[]): Fact[] {
  return [...facts].sort((a, b) => Number(isCurrent(b)) - Number(isCurrent(a)) || (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

export type FactSort = { readonly key: "fact" | "kind" | "added"; readonly dir: "asc" | "desc" };

export function filterFacts(facts: readonly Fact[], text: string): Fact[] {
  const needle = text.trim().toLowerCase();
  return needle === "" ? [...facts] : facts.filter((fact) => [fact.statement, fact.kind, ...fact.tags].some((part) => part.toLowerCase().includes(needle)));
}

export function sortFacts(facts: readonly Fact[], sort: FactSort | null): Fact[] {
  const base = orderFacts(facts);
  if (sort === null) {
    return base;
  }
  const value = (fact: Fact): string => (sort.key === "fact" ? fact.statement.toLowerCase() : sort.key === "kind" ? fact.kind : (fact.createdAt ?? ""));
  const sign = sort.dir === "asc" ? 1 : -1;
  return base.sort((a, b) => sign * value(a).localeCompare(value(b)));
}

export const parseTags = (text: string): string[] => [...new Set(text.split(",").map((tag) => tag.trim()).filter((tag) => tag !== ""))];
