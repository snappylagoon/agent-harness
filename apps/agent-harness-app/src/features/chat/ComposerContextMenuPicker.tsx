import { useEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode, Ref } from "react";

import { assertNever } from "@agent-harness/client-sdk";

import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { LoadState, isLoaded } from "../../client/LoadState";
import { SearchViewKind } from "./MentionSearchState";
import type { SearchView } from "./MentionSearchState";
import { groupByKind } from "./PickerEntries";
import type { PickerRow } from "./PickerEntries";
import { RowView } from "./PickerRow";
import { PickerSource, PickerTrigger } from "./PickerState";

// The inline picker (cmdk in a Popover above the message box): the rows of `/` (commands) or `$` (skills). The state machine, the filtering and the
// keys are the composer's (`usePicker`); this draws one frame of them. The box keeps the focus, so the popover never takes it and a click on a row
// does not blur the box. A picker opened by Ctrl+Shift+K has a search box of its own, which then takes the focus.

export type ComposerContextMenuPickerProps = {
  readonly anchor: HTMLElement | null;
  readonly trigger: PickerTrigger;
  readonly source: PickerSource;
  readonly query: string;
  readonly rows: readonly PickerRow[];
  /** The load state of the in-memory `/` and `$` lists; the `@` list is drawn from `search`. */
  readonly lists: LoadState;
  /** The state of the file search behind `@` (from `searchView`); null for `/` and `$`. */
  readonly search: SearchView | null;
  /** Ask the search again after it failed. */
  readonly onRetry: () => void;
  /** The row to highlight; -1 when none can be chosen. */
  readonly index: number;
  /** The id of the popover: the box's aria-controls (a dialog is a valid popup of a combobox). */
  readonly popupId: string;
  readonly onQuery: (query: string) => void;
  readonly onChoose: (row: PickerRow) => void;
  readonly onSearchKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly onSearchBlur: () => void;
  /** The ids cmdk gave the highlighted row and the list, for the box's aria-activedescendant and aria-controls; null when none. */
  readonly onActive: (ids: { readonly item: string; readonly list: string } | null) => void;
};

const LABEL: Readonly<Record<PickerTrigger, string>> = { [PickerTrigger.Commands]: "Commands", [PickerTrigger.Skills]: "Skills", [PickerTrigger.Mention]: "Files and folders" };
const WORD: Readonly<Record<PickerTrigger, { readonly plural: string; readonly one: string; readonly empty: string }>> = {
  [PickerTrigger.Commands]: { plural: "commands", one: "command", empty: "No command matches." },
  [PickerTrigger.Skills]: { plural: "skills", one: "skill", empty: "No skill matches." },
  [PickerTrigger.Mention]: { plural: "files and folders", one: "file or folder", empty: "No file or folder matches." },
};

export default function ComposerContextMenuPicker({ anchor, trigger, source, query, rows, lists, search, onRetry, index, popupId, onQuery, onChoose, onSearchKeyDown, onSearchBlur, onActive }: ComposerContextMenuPickerProps) {
  const words = WORD[trigger];
  const list = useRef<HTMLDivElement | null>(null);
  const selected = index >= 0 ? (rows[index]?.id ?? "") : "";

  // The row the screen reader should hear (aria-activedescendant of the box): the id cmdk gave the highlighted row. cmdk marks the row in its own
  // effects, after this component has drawn, so it is read a tick later.
  useEffect(() => {
    const timer = setTimeout(() => {
      const element = list.current?.querySelector("[cmdk-item][aria-selected=true]");
      // The box keeps the focus and the keys are ours, so cmdk never scrolls: keep the highlighted row in view ("nearest": no jump when it already is).
      element?.scrollIntoView({ block: "nearest" });
      const item = element?.id;
      onActive(item === undefined || item === "" || list.current === null ? null : { item, list: list.current.id });
    }, 0);
    return () => clearTimeout(timer);
  }, [selected, rows, lists, onActive]);
  useEffect(() => () => onActive(null), [onActive]);

  return (
    <Popover open>
      <PopoverContent
        id={popupId}
        anchor={anchor}
        side="top"
        align="start"
        sideOffset={8}
        initialFocus={source === PickerSource.Shortcut}
        finalFocus={false}
        aria-label={LABEL[trigger]}
        className="w-(--anchor-width) max-w-[calc(100vw-2rem)] gap-0 p-0"
        // The box keeps the focus when a row is clicked.
        onMouseDown={(event) => {
          if (!(event.target instanceof HTMLInputElement)) {
            event.preventDefault();
          }
        }}
      >
        <PickerBody trigger={trigger} source={source} query={query} rows={rows} lists={lists} search={search} onRetry={onRetry} selected={selected} listRef={list} onQuery={onQuery} onChoose={onChoose} onSearchKeyDown={onSearchKeyDown} onSearchBlur={onSearchBlur} />
      </PopoverContent>
    </Popover>
  );
}

type Words = (typeof WORD)[PickerTrigger];

/** The status rows of the in-memory lists (the rows themselves are drawn by `Rows`). */
function LoadRows({ lists, words }: { lists: LoadState; words: Words }) {
  if (lists === LoadState.Loading) {
    return <StatusRow>{`Loading ${words.plural}`}</StatusRow>;
  }
  return lists === LoadState.Failed ? <AlertRow>{`The ${words.plural} could not be loaded.`}</AlertRow> : null;
}

/** What the `@` search draws besides the results: the hint, the loading row, the empty message, the error with its retry. */
function SearchRows({ search, words, onRetry }: { search: SearchView; words: Words; onRetry: () => void }) {
  switch (search.kind) {
    case SearchViewKind.Idle:
      return <div className="px-3 py-4 text-sm text-muted-foreground">Type to search files and folders</div>;
    case SearchViewKind.Loading:
      return <StatusRow>Searching</StatusRow>;
    case SearchViewKind.List:
      return null;
    case SearchViewKind.Empty:
      return <CommandEmpty>{words.empty}</CommandEmpty>;
    case SearchViewKind.Error:
      return (
        <AlertRow>
          <span className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate">{search.message}</span>
            {search.canRetry ? (
              <Button type="button" size="sm" variant="outline" onClick={onRetry}>
                Retry
              </Button>
            ) : null}
          </span>
        </AlertRow>
      );
    default:
      return assertNever(search, "search view");
  }
}

function StatusRow({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
      <Spinner className="size-4" />
      {children}
    </div>
  );
}

function AlertRow({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="px-3 py-4 text-sm text-destructive">
      {children}
    </div>
  );
}

// The hook's index is an index into `rows`. `groupByKind` keeps the kind order Commands, Skills, Files, Folders, which is the order `rowsForScope`
// gives `rows`, so the grouped rows stay in the order of `rows` and cmdk's highlight (by row id) stays aligned with the hook's index.
function Rows({ rows, onChoose, dimmed }: { rows: readonly PickerRow[]; onChoose: (row: PickerRow) => void; dimmed: boolean }) {
  const item = (row: PickerRow) => (
    <CommandItem key={row.id} value={row.id} disabled={!row.selectable} title={row.reason ?? undefined} onSelect={() => onChoose(row)} className="items-start data-[disabled=true]:pointer-events-auto data-[disabled=true]:cursor-not-allowed">
      <RowView row={row} />
    </CommandItem>
  );
  // Every section has its heading, also when the list has only one.
  const body = groupByKind(rows).map((group) => (
    <CommandGroup key={group.kind} heading={group.label}>
      {group.rows.map(item)}
    </CommandGroup>
  ));
  return dimmed ? <div className="opacity-60">{body}</div> : <>{body}</>;
}

type PickerBodyProps = Pick<ComposerContextMenuPickerProps, "trigger" | "source" | "query" | "rows" | "lists" | "search" | "onRetry" | "onQuery" | "onChoose" | "onSearchKeyDown" | "onSearchBlur"> & {
  /** The id of the highlighted row; empty when none. */
  readonly selected: string;
  readonly listRef: Ref<HTMLDivElement>;
};

/** The frame inside the popover: the optional search box, the list (rows or the state of the search) and the result count for a screen reader. Exported for its tests. */
export function PickerBody({ trigger, source, query, rows, lists, search, onRetry, selected, listRef, onQuery, onChoose, onSearchKeyDown, onSearchBlur }: PickerBodyProps) {
  const words = WORD[trigger];
  // The `@` list is drawn from the search view, the others from the load state.
  const showRows = search === null ? isLoaded(lists) : search.kind === SearchViewKind.Loading || search.kind === SearchViewKind.List;
  const count = (search === null ? isLoaded(lists) : search.kind === SearchViewKind.List) ? `${rows.length} ${rows.length === 1 ? words.one : words.plural}` : "";
  return (
    <Command shouldFilter={false} value={selected} onValueChange={() => undefined} loop={false} label={`Search ${words.plural}`} onKeyDown={onSearchKeyDown} className="rounded-lg!">
      {source === PickerSource.Shortcut ? <CommandInput value={query} onValueChange={onQuery} onBlur={onSearchBlur} placeholder={`Search ${words.plural}`} aria-label={`Search ${words.plural}`} autoFocus /> : null}
      <CommandList ref={listRef} label={LABEL[trigger]} className="[scrollbar-gutter:stable] [scrollbar-width:thin]! [&::-webkit-scrollbar]:block! [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border">
        {search === null ? <LoadRows lists={lists} words={words} /> : null}
        {search === null && isLoaded(lists) && rows.length === 0 ? <CommandEmpty>{words.empty}</CommandEmpty> : null}
        {showRows ? <Rows rows={rows} onChoose={onChoose} dimmed={search?.kind === SearchViewKind.Loading} /> : null}
        {search === null ? null : <SearchRows search={search} words={words} onRetry={onRetry} />}
      </CommandList>
      <div role="status" aria-live="polite" className="sr-only">
        {count}
      </div>
    </Command>
  );
}
