import { InfoIcon } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactNode } from "react";

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { assertNever } from "@agent-harness/client-sdk";
import { Spinner } from "@/components/ui/spinner";
import { LoadState, isLoaded, loadState } from "../../client/LoadState";
import { useCommandList, useSkillList } from "./Menus";
import { ORIGIN_LABEL, commandRow, filterRows, groupByOrigin, skillRow } from "./PickerEntries";
import type { PickerRow } from "./PickerEntries";
import { RowView } from "./PickerRow";

// The lists inside the "+" menu's submenus (a lazy chunk: it loads when the menu is first opened). Skills and Commands are cmdk lists with a search
// box at the top and choose a row. Each list loads when its submenu opens and says so while it loads, and when it fails.

/** The keys of a search box inside a menu are the box's: the menu's type-ahead and arrows must not take them. */
const keepKeys = (event: { stopPropagation: () => void; key: string }): void => {
  if (event.key !== "Escape") {
    event.stopPropagation();
  }
};

/** What a list shows besides its rows: a spinner while it loads, an alert when it failed. */
function State({ state, what }: { state: LoadState; what: string }) {
  switch (state) {
    case LoadState.Loading:
      return (
        <div role="status" className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          {`Loading ${what}`}
        </div>
      );
    case LoadState.Failed:
      return (
        <div role="alert" className="px-2 py-2 text-sm text-destructive">
          {`The ${what} could not be loaded.`}
        </div>
      );
    case LoadState.Empty:
    case LoadState.Ready:
    case LoadState.Refreshing:
      return null;
    default:
      return assertNever(state, "load state");
  }
}

/** `onInspect`: the row has an info button that opens what it names without choosing it (a skill). */
function Item({ row, onChoose, onInspect }: { row: PickerRow; onChoose: (row: PickerRow) => void; onInspect?: (name: string) => void }) {
  return (
    <CommandItem value={row.id} disabled={!row.selectable} title={row.reason ?? undefined} onSelect={() => onChoose(row)} className={`items-start data-[disabled=true]:pointer-events-auto data-[disabled=true]:cursor-not-allowed ${onInspect === undefined ? "" : "relative pr-9"}`}>
      <RowView row={row} />
      {onInspect === undefined ? null : (
        <button
          type="button"
          aria-label={`Inspect ${row.name}`}
          title="Inspect"
          className="absolute top-1.5 right-1.5 rounded-md p-1 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onInspect(row.name);
          }}
        >
          <InfoIcon aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </CommandItem>
  );
}

function SearchList({ what, query, onQuery, state, none, children }: { what: string; query: string; onQuery: (query: string) => void; state: LoadState; none: boolean; children: ReactNode }) {
  return (
    <Command shouldFilter={false} label={`Search ${what}`} onKeyDown={keepKeys} className="rounded-lg!">
      <CommandInput wrapperClassName="px-0 pb-2" value={query} onValueChange={onQuery} placeholder={`Search ${what}`} aria-label={`Search ${what}`} />
      <CommandList className={`max-h-72 overflow-y-auto [scrollbar-gutter:stable] [scrollbar-width:thin]! [&::-webkit-scrollbar]:block! [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border`}>
        <State state={state} what={what} />
        {none ? <CommandEmpty>{`No ${what} match.`}</CommandEmpty> : null}
        {children}
      </CommandList>
    </Command>
  );
}

export function SkillsList({ onChoose, onInspect }: { onChoose: (row: PickerRow) => void; onInspect?: (name: string) => void }) {
  const skills = useSkillList(true);
  const skillState = loadState(skills);
  const [query, setQuery] = useState("");
  const rows = useMemo(() => filterRows((skills.data ?? []).map(skillRow), query), [skills.data, query]);
  return (
    <SearchList what="skills" query={query} onQuery={setQuery} state={skillState} none={isLoaded(skillState) && rows.length === 0}>
      {rows.map((row) => (
        <Item key={row.id} row={row} onChoose={onChoose} {...(onInspect === undefined ? {} : { onInspect })} />
      ))}
    </SearchList>
  );
}

export function CommandsList({ sessionId, onChoose }: { sessionId: string | null; onChoose: (row: PickerRow) => void }) {
  const commands = useCommandList(sessionId, true);
  const commandState = loadState(commands);
  const [query, setQuery] = useState("");
  const groups = useMemo(() => groupByOrigin(filterRows((commands.data ?? []).map(commandRow), query)), [commands.data, query]);
  return (
    <SearchList what="commands" query={query} onQuery={setQuery} state={commandState} none={isLoaded(commandState) && groups.length === 0}>
      {groups.map((group) => (
        <CommandGroup key={group.origin} heading={ORIGIN_LABEL[group.origin]}>
          {group.rows.map((row) => (
            <Item key={row.id} row={row} onChoose={onChoose} />
          ))}
        </CommandGroup>
      ))}
    </SearchList>
  );
}
