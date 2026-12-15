import { useEffect, useRef } from "react";
import type { KeyboardEvent } from "react";

import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { LoadState, isLoaded } from "../../client/LoadState";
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
  readonly status: LoadState;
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

export default function ComposerContextMenuPicker({ anchor, trigger, source, query, rows, status, index, popupId, onQuery, onChoose, onSearchKeyDown, onSearchBlur, onActive }: ComposerContextMenuPickerProps) {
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
  }, [selected, rows, status, onActive]);
  useEffect(() => () => onActive(null), [onActive]);

  const count = isLoaded(status) ? `${rows.length} ${rows.length === 1 ? words.one : words.plural}` : "";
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
        <Command shouldFilter={false} value={selected} onValueChange={() => undefined} loop={false} label={`Search ${words.plural}`} onKeyDown={onSearchKeyDown} className="rounded-lg!">
          {source === PickerSource.Shortcut ? <CommandInput value={query} onValueChange={onQuery} onBlur={onSearchBlur} placeholder={`Search ${words.plural}`} aria-label={`Search ${words.plural}`} autoFocus /> : null}
          <CommandList ref={list} label={LABEL[trigger]} className="[scrollbar-width:thin]! [&::-webkit-scrollbar]:block! [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border">
            {status === LoadState.Loading ? (
              <div role="status" className="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
                <Spinner className="size-4" />
                {`Loading ${words.plural}`}
              </div>
            ) : null}
            {status === LoadState.Failed ? (
              <div role="alert" className="px-3 py-4 text-sm text-destructive">
                {`The ${words.plural} could not be loaded.`}
              </div>
            ) : null}
            {isLoaded(status) && rows.length === 0 ? <CommandEmpty>{words.empty}</CommandEmpty> : null}
            {isLoaded(status)
              ? rows.map((row) => (
                  <CommandItem key={row.id} value={row.id} disabled={!row.selectable} title={row.reason ?? undefined} onSelect={() => onChoose(row)} className="items-start data-[disabled=true]:pointer-events-auto data-[disabled=true]:cursor-not-allowed">
                    <RowView row={row} />
                  </CommandItem>
                ))
              : null}
          </CommandList>
          <div role="status" aria-live="polite" className="sr-only">
            {count}
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
