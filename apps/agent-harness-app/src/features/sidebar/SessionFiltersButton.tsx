import { ChevronDownIcon, ListFilterIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { Input } from "@/components/ui/input";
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

/** A dialog combobox keeps multi-selection on shared checkboxes, including their keyboard behavior. */
function FilterChoices({ title, options, chosen, onToggle }: {
  title: string;
  options: readonly (readonly [string, string])[];
  chosen: readonly string[];
  onToggle: (value: string) => void;
}) {
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const selected = options.filter(([value]) => chosen.includes(value)).map(([, label]) => label);
  const summary = selected.length === 0 ? "Any" : selected.length === 1 ? selected[0] : `${selected.length} selected`;
  const terms = query.toLocaleLowerCase().trim().split(/\s+/);
  const shown = options.filter(([, label]) => terms.every((term) => label.toLocaleLowerCase().includes(term)));
  return (
    <Group title={title}>
      <Popover onOpenChange={(open) => { if (open) setQuery(""); }}>
        <PopoverTrigger render={<Button type="button" variant="outline" role="combobox" aria-haspopup="dialog" aria-controls={id} aria-label={title} aria-description={selected.join(", ") || "Any"} className="w-full justify-between" />}>
          <span className="min-w-0 truncate" title={selected.join(", ") || "Any"}>{summary}</span>
          <ChevronDownIcon aria-hidden="true" className="size-4" />
        </PopoverTrigger>
        <PopoverContent id={id} aria-label={`${title} filter`} align="start" initialFocus={search}
          className="max-h-[min(24rem,var(--available-height))] w-[min(20rem,calc(100vw-2rem))] overflow-hidden">
          <Input ref={search} className="shrink-0" aria-label={`Search ${title.toLowerCase()} options`} placeholder="Search options" value={query} onChange={(event) => setQuery(event.target.value)} />
          <div role="group" aria-label={`${title} options`} className="flex min-h-0 flex-col gap-2 overflow-y-auto p-0.5">
            {shown.map(([value, label]) => <Check key={value} label={label} checked={chosen.includes(value)} onChange={() => onToggle(value)} />)}
            {shown.length === 0 ? <p role="status" className="py-2 text-muted-foreground">No matching options</p> : null}
          </div>
        </PopoverContent>
      </Popover>
    </Group>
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
      <FilterChoices title={title} options={options} chosen={filters[key]} onToggle={(value) => send({ kind: FilterEventKind.Toggled, key, value })} />
    );
  const same = (values: readonly string[]) => values.map((value) => [value, value] as const);
  const inProject = projectId !== null;
  return (
    <>
      {group("Status", "statuses", STATUS_OPTIONS)}
      <Group title="Last request">
        <ChoiceSelect aria-label="Last request" className="w-full" value={filters.updated}
          options={UPDATED_OPTIONS.map(([value, label]) => ({ value, label }))}
          onChange={(updated) => send({ kind: FilterEventKind.UpdatedChosen, updated })} />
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
