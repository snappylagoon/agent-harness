import { useEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode, Ref } from "react";

import { assertNever } from "@agent-harness/client-sdk";

import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { ComposerContextMenuPanel } from "./ComposerContextMenuPanel";
import { Spinner } from "@/components/ui/spinner";
import { LoadState, isLoaded } from "../../client/LoadState";
import { SearchViewKind } from "./MentionSearchState";
import type { SearchView } from "./MentionSearchState";
import { groupByKind } from "./PickerEntries";
import type { PickerRow } from "./PickerEntries";
import { RowView } from "./PickerRow";
import { PickerSource, PickerTrigger } from "./PickerState";


export type ComposerContextMenuPickerProps = {
  readonly anchor: HTMLElement | null;
  readonly trigger: PickerTrigger;
  readonly source: PickerSource;
  readonly query: string;
  readonly rows: readonly PickerRow[];
  readonly lists: LoadState;
  readonly search: SearchView | null;
  readonly onRetry: () => void;
  readonly index: number;
  readonly popupId: string;
  readonly onQuery: (query: string) => void;
  readonly onChoose: (row: PickerRow) => void;
  readonly onSearchKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly onSearchBlur: () => void;
  readonly onActive: (ids: { readonly item: string; readonly list: string } | null) => void;
};

const LABEL: Readonly<Record<PickerTrigger, string>> = {
  [PickerTrigger.Commands]: "Commands",
  [PickerTrigger.Skills]: "Skills",
  [PickerTrigger.Prompts]: "Prompts",
  [PickerTrigger.Mention]: "Files and folders",
};
const WORD: Readonly<Record<PickerTrigger, { readonly plural: string; readonly one: string; readonly empty: string }>> = {
  [PickerTrigger.Commands]: { plural: "commands", one: "command", empty: "No command matches." },
  [PickerTrigger.Skills]: { plural: "skills", one: "skill", empty: "No skill matches." },
  [PickerTrigger.Prompts]: { plural: "prompts", one: "prompt", empty: "No prompt matches." },
  [PickerTrigger.Mention]: { plural: "files and folders", one: "file or folder", empty: "No file or folder matches." },
};

export default function ComposerContextMenuPicker({ anchor, trigger, source, query, rows, lists, search, onRetry, index, popupId, onQuery, onChoose, onSearchKeyDown, onSearchBlur, onActive }: ComposerContextMenuPickerProps) {
  const words = search !== null ? WORD[PickerTrigger.Mention] : WORD[trigger];
  const label = search !== null ? LABEL[PickerTrigger.Mention] : LABEL[trigger];
  const list = useRef<HTMLDivElement | null>(null);
  const selected = index >= 0 ? (rows[index]?.id ?? "") : "";

  useEffect(() => {
    const timer = setTimeout(() => {
      const element = list.current?.querySelector("[cmdk-item][aria-selected=true]");
      element?.scrollIntoView({ block: "nearest" });
      const item = element?.id;
      onActive(item === undefined || item === "" || list.current === null ? null : { item, list: list.current.id });
    }, 0);
    return () => clearTimeout(timer);
  }, [selected, rows, lists, onActive]);
  useEffect(() => () => onActive(null), [onActive]);

  return (
    <ComposerContextMenuPanel
      id={popupId}
      anchor={anchor}
      label={label}
      initialFocus={source === PickerSource.Shortcut}
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) {
          event.preventDefault();
        }
      }}
    >
      <PickerBody trigger={trigger} source={source} query={query} rows={rows} lists={lists} search={search} onRetry={onRetry} selected={selected} listRef={list} onQuery={onQuery} onChoose={onChoose} onSearchKeyDown={onSearchKeyDown} onSearchBlur={onSearchBlur} />
    </ComposerContextMenuPanel>
  );
}

type Words = (typeof WORD)[PickerTrigger];

function LoadRows({ lists, words }: { lists: LoadState; words: Words }) {
  if (lists === LoadState.Loading) {
    return <StatusRow>{`Loading ${words.plural}`}</StatusRow>;
  }
  return lists === LoadState.Failed ? <AlertRow>{`The ${words.plural} could not be loaded.`}</AlertRow> : null;
}

function SearchRows({ search, hasRows, words, onRetry }: { search: SearchView; hasRows: boolean; words: Words; onRetry: () => void }) {
  switch (search.kind) {
    case SearchViewKind.Idle:
      return hasRows ? null : <div className="px-3 py-4 text-sm text-muted-foreground">Type to search files and folders</div>;
    case SearchViewKind.Loading:
      return <StatusRow>Searching</StatusRow>;
    case SearchViewKind.List:
      return null;
    case SearchViewKind.Empty:
      return hasRows ? null : <CommandEmpty>{words.empty}</CommandEmpty>;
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

function Rows({ rows, onChoose, dimmed }: { rows: readonly PickerRow[]; onChoose: (row: PickerRow) => void; dimmed: boolean }) {
  const item = (row: PickerRow) => (
    <CommandItem key={row.id} value={row.id} disabled={!row.selectable} title={row.reason ?? undefined} onSelect={() => onChoose(row)} className="items-start data-[disabled=true]:pointer-events-auto data-[disabled=true]:cursor-not-allowed">
      <RowView row={row} />
    </CommandItem>
  );
  const body = groupByKind(rows).map((group) => (
    <CommandGroup key={group.kind} heading={group.label}>
      {group.rows.map(item)}
    </CommandGroup>
  ));
  return dimmed ? <div className="opacity-60">{body}</div> : <>{body}</>;
}

type PickerBodyProps = Pick<ComposerContextMenuPickerProps, "trigger" | "source" | "query" | "rows" | "lists" | "search" | "onRetry" | "onQuery" | "onChoose" | "onSearchKeyDown" | "onSearchBlur"> & {
  readonly selected: string;
  readonly listRef: Ref<HTMLDivElement>;
};

export function PickerBody({ trigger, source, query, rows, lists, search, onRetry, selected, listRef, onQuery, onChoose, onSearchKeyDown, onSearchBlur }: PickerBodyProps) {
  const words = search !== null ? WORD[PickerTrigger.Mention] : WORD[trigger];
  const label = search !== null ? LABEL[PickerTrigger.Mention] : LABEL[trigger];
  const showRows = search === null ? isLoaded(lists) : rows.length > 0 || search.kind === SearchViewKind.Loading || search.kind === SearchViewKind.List;
  const count = (search === null ? isLoaded(lists) : search.kind === SearchViewKind.List || rows.length > 0) ? `${rows.length} ${rows.length === 1 ? words.one : words.plural}` : "";
  return (
    <Command shouldFilter={false} value={selected} onValueChange={() => undefined} loop={false} label={`Search ${words.plural}`} onKeyDown={onSearchKeyDown} className="rounded-lg!">
      {source === PickerSource.Shortcut ? <CommandInput value={query} onValueChange={onQuery} onBlur={onSearchBlur} placeholder={`Search ${words.plural}`} aria-label={`Search ${words.plural}`} autoFocus /> : null}
      <CommandList ref={listRef} label={label} className="[scrollbar-width:auto]! [&::-webkit-scrollbar]:block! [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border">
        {search === null ? <LoadRows lists={lists} words={words} /> : null}
        {search === null && isLoaded(lists) && rows.length === 0 ? <CommandEmpty>{words.empty}</CommandEmpty> : null}
        {showRows ? <Rows rows={rows} onChoose={onChoose} dimmed={search?.kind === SearchViewKind.Loading && rows.every((row) => row.kind !== "attachment")} /> : null}
        {search === null ? null : <SearchRows search={search} hasRows={rows.length > 0} words={words} onRetry={onRetry} />}
      </CommandList>
      <div role="status" aria-live="polite" className="sr-only">
        {count}
      </div>
    </Command>
  );
}
