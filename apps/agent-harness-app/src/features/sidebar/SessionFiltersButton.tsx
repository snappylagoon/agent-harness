import { ListFilterIcon } from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { isArchived } from "../sessions/Edit";
import { useSessionCheckouts } from "../workspaces/ProjectCheckouts";
import { modelOf } from "./Grouping";
import { useScopedSessions } from "./ScopedSessions";
import { FilterEventKind, StatusFilter, UpdatedFilter, activeFilterCount } from "./SessionFilters";
import type { FilterEvent, ListFilterKey, SessionFilters } from "./SessionFilters";
import { setStatusLabels, useStatusLabels } from "./StatusLabels";

const STATUS_OPTIONS: readonly (readonly [StatusFilter, string])[] = [[StatusFilter.NeedsInput, "Needs input"], [StatusFilter.Working, "Working"], [StatusFilter.RecentlyDone, "Recently done"]];
const UPDATED_OPTIONS: readonly (readonly [UpdatedFilter, string])[] = [[UpdatedFilter.Any, "Any time"], [UpdatedFilter.Day, "24 hours"], [UpdatedFilter.Week, "7 days"], [UpdatedFilter.Month, "30 days"]];

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">{title}</legend>
      {children}
    </fieldset>
  );
}

// The label sits beside the box: a wrapping label can pass one click on to it a second time.
function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Checkbox id={id} aria-label={label} checked={checked} onCheckedChange={(on) => onChange(on === true)} />
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer truncate" title={label}>{label}</label>
    </div>
  );
}

/** The options of the open popover, read from the sessions of the scope. Chats and projects offer different groups. */
function FilterPanel({ projectId, filters, send }: { projectId: string | null; filters: SessionFilters; send: (event: FilterEvent) => void }) {
  const sessions = useScopedSessions(projectId);
  const checkoutOf = useSessionCheckouts(projectId);
  const labels = useStatusLabels();
  const rows = (sessions.data ?? []).filter((row) => !isArchived(row));
  // A chosen value stays offered when its last session goes, so it can be unchecked.
  const distinct = (chosen: readonly string[], values: readonly (string | null)[]) =>
    [...new Set([...chosen, ...values.filter((value): value is string => value !== null && value !== "")])].sort();
  const group = (title: string, key: ListFilterKey, options: readonly (readonly [string, string])[]) =>
    options.length === 0 ? null : (
      <Group title={title}>
        {options.map(([value, label]) => <Check key={value} label={label} checked={filters[key].includes(value)} onChange={() => send({ kind: FilterEventKind.Toggled, key, value })} />)}
      </Group>
    );
  const same = (values: readonly string[]) => values.map((value) => [value, value] as const);
  const inProject = projectId !== null;
  return (
    <>
      {group("Status", "statuses", STATUS_OPTIONS)}
      <Group title="Last request">
        <div className="flex flex-wrap gap-1">
          {UPDATED_OPTIONS.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={filters.updated === value} onClick={() => send({ kind: FilterEventKind.UpdatedChosen, updated: value })}
              className="rounded-md border px-2 py-1 text-xs outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:bg-accent aria-pressed:font-medium">{label}</button>
          ))}
        </div>
      </Group>
      {inProject ? group("Branch", "branches", same(distinct(filters.branches, rows.flatMap((row) => [...(checkoutOf(row.id)?.branches ?? [])])))) : null}
      {group("Model", "models", same(distinct(filters.models, rows.map(modelOf))))}
      {group("Agent", "agents", same(distinct(filters.agents, rows.map((row) => row.agentRef))))}
      <Group title="Show">
        {inProject
          ? <Check label="Only sessions in a worktree" checked={filters.worktreeOnly} onChange={(on) => send({ kind: FilterEventKind.Flagged, key: "worktreeOnly", on })} />
          : <Check label="Only Council chats" checked={filters.councilOnly} onChange={(on) => send({ kind: FilterEventKind.Flagged, key: "councilOnly", on })} />}
        <Check label="Show status labels" checked={labels} onChange={setStatusLabels} />
      </Group>
    </>
  );
}

export function SessionFiltersButton({ projectId, filters, send }: { projectId: string | null; filters: SessionFilters; send: (event: FilterEvent) => void }) {
  const count = activeFilterCount(filters);
  const scope = projectId === null ? "Chat filters" : "Project filters";
  return (
    <Popover>
      <PopoverTrigger aria-label="Search filters" title="Search filters" data-active={count > 0}
        className="relative inline-flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 data-[active=true]:bg-sidebar-accent data-[active=true]:text-foreground aria-expanded:bg-sidebar-accent">
        <ListFilterIcon className="size-4" aria-hidden="true" />
        {count > 0 ? <span className="absolute top-0 right-0 text-[10px] leading-none font-medium tabular-nums">{count}</span> : null}
      </PopoverTrigger>
      <PopoverContent align="start" side="bottom" aria-label={scope} className="max-h-[70vh] w-64 gap-3 overflow-y-auto">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">{scope}</span>
          <button type="button" disabled={count === 0} onClick={() => send({ kind: FilterEventKind.Cleared })} className="text-xs underline disabled:no-underline disabled:opacity-50">Clear filters</button>
        </div>
        <FilterPanel projectId={projectId} filters={filters} send={send} />
      </PopoverContent>
    </Popover>
  );
}
