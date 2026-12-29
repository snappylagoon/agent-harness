import { assertNever } from "@agent-harness/client-sdk";

import { modelOf } from "./Grouping";
import type { SessionRow } from "./Grouping";

export const StatusFilter = { NeedsInput: "needs_input", Working: "working", RecentlyDone: "recently_done" } as const;
export type StatusFilter = (typeof StatusFilter)[keyof typeof StatusFilter];

export const UpdatedFilter = { Any: "any", Day: "day", Week: "week", Month: "month" } as const;
export type UpdatedFilter = (typeof UpdatedFilter)[keyof typeof UpdatedFilter];

const WINDOW_DAYS: Record<UpdatedFilter, number | null> = { any: null, day: 1, week: 7, month: 30 };

export type ListFilterKey = "statuses" | "models" | "agents" | "branches";
export type FlagFilterKey = "councilOnly" | "worktreeOnly";

export type SessionFilters = {
  readonly statuses: readonly string[];
  readonly models: readonly string[];
  readonly agents: readonly string[];
  readonly branches: readonly string[];
  readonly updated: UpdatedFilter;
  readonly councilOnly: boolean;
  readonly worktreeOnly: boolean;
};

export const NO_FILTERS: SessionFilters = { statuses: [], models: [], agents: [], branches: [], updated: UpdatedFilter.Any, councilOnly: false, worktreeOnly: false };

export const FilterEventKind = { Toggled: "toggled", Flagged: "flagged", UpdatedChosen: "updated_chosen", Cleared: "cleared" } as const;

export type FilterEvent =
  | { readonly kind: typeof FilterEventKind.Toggled; readonly key: ListFilterKey; readonly value: string }
  | { readonly kind: typeof FilterEventKind.Flagged; readonly key: FlagFilterKey; readonly on: boolean }
  | { readonly kind: typeof FilterEventKind.UpdatedChosen; readonly updated: UpdatedFilter }
  | { readonly kind: typeof FilterEventKind.Cleared };

export function filtersTransition(filters: SessionFilters, event: FilterEvent): SessionFilters {
  switch (event.kind) {
    case FilterEventKind.Toggled: {
      const held = filters[event.key];
      return { ...filters, [event.key]: held.includes(event.value) ? held.filter((value) => value !== event.value) : [...held, event.value] };
    }
    case FilterEventKind.Flagged:
      return { ...filters, [event.key]: event.on };
    case FilterEventKind.UpdatedChosen:
      return { ...filters, updated: event.updated };
    case FilterEventKind.Cleared:
      return NO_FILTERS;
    default:
      return assertNever(event, "filter event");
  }
}

export const activeFilterCount = (filters: SessionFilters): number =>
  filters.statuses.length + filters.models.length + filters.agents.length + filters.branches.length +
  (filters.updated === UpdatedFilter.Any ? 0 : 1) + (filters.councilOnly ? 1 : 0) + (filters.worktreeOnly ? 1 : 0);

export type FilterFacts = {
  readonly statuses: readonly StatusFilter[];
  readonly branches: readonly string[];
  readonly inWorktree: boolean;
  readonly council: boolean;
  readonly now: number;
};

/** Values of one group widen the match; different groups narrow it. */
export function matchesFilters(row: SessionRow, filters: SessionFilters, facts: FilterFacts): boolean {
  const any = (chosen: readonly string[], held: readonly string[]) => chosen.length === 0 || held.some((value) => chosen.includes(value));
  const days = WINDOW_DAYS[filters.updated];
  const model = modelOf(row);
  return any(filters.statuses, facts.statuses)
    && any(filters.models, model === null ? [] : [model])
    && any(filters.agents, [row.agentRef])
    && any(filters.branches, facts.branches)
    && (days === null || facts.now - Date.parse(row.lastUserRequestAt ?? row.createdAt) <= days * 86_400_000)
    && (!filters.councilOnly || facts.council)
    && (!filters.worktreeOnly || facts.inWorktree);
}
