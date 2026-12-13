import { KanbanIcon, LayoutGridIcon, ListIcon, PlusIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { COLLECTION_VIEWS, readView, writeView } from "./Collection";
import type { CollectionView } from "./Collection";

// The head of a collection in the settings, the same in every tab that lists things (Skills, MCP servers, Tools, Plugins, Folders; the page's own header names it):
// row 1 is <search> and, at the right, <list or grid> <refresh> <new>; row 2 holds the filters, when the collection has any.

/** The view of a collection, remembered between visits under `key`. */
export function useCollectionView(key: string): readonly [CollectionView, (view: CollectionView) => void] {
  const [view, setView] = useState<CollectionView>(() => readView(key));
  return [
    view,
    (next) => {
      setView(next);
      writeView(key, next);
    },
  ];
}

export function CollectionToolbar<V extends string = CollectionView>({
  noun,
  search,
  onSearch,
  view,
  onView,
  views,
  newLabel,
  onNew,
  newDisabled = false,
  newHint,
  onRefresh,
  refreshing = false,
  filters,
  extra,
}: {
  /** What the collection holds, plural, for the labels: `skills`, `servers`. */
  readonly noun: string;
  readonly search: string;
  readonly onSearch: (text: string) => void;
  /** The list or grid choice is there only when both are given. */
  readonly view?: V;
  readonly onView?: (view: V) => void;
  /** The choices of the toggle (`list`, `grid` or `board`, in the order shown); the list and grid pair when not given. */
  readonly views?: readonly { readonly value: V; readonly label: string }[];
  /** The add button is there only when both are given (Tools and Plugins are read-only). */
  readonly newLabel?: string;
  readonly onNew?: () => void;
  readonly newDisabled?: boolean;
  /** Why the button is off, when it is. */
  readonly newHint?: string;
  /** Reads the items again from the engine; the button is there only when this is given. */
  readonly onRefresh?: () => void;
  /** The items are being read again. */
  readonly refreshing?: boolean;
  /** The second row: the filters of the collection (see `FilterGroup`); no row when there is none. */
  readonly filters?: ReactNode;
  /** Buttons that come before the add button (Import, in the Agents tab). */
  readonly extra?: ReactNode;
}) {
  const choices = (views ?? COLLECTION_VIEWS) as readonly { readonly value: V; readonly label: string }[];
  return (
    <div className="mb-4 flex flex-col gap-3">
      <div className="flex h-(--chrome-height) shrink-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] [&_button]:h-(--chrome-control-height) [&_button]:shrink-0" role="toolbar" aria-label={`Tools for the ${noun}`}>
        <InputGroup className="h-(--chrome-control-height) max-w-sm min-w-48 flex-1">
          <InputGroupAddon>
            <SearchIcon aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput className="h-(--chrome-control-height)" type="search" value={search} placeholder={`Search ${noun}`} aria-label={`Search ${noun}`} onChange={(event) => onSearch(event.target.value)} />
        </InputGroup>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {view === undefined || onView === undefined ? null : (
            <ToggleGroup
              variant="outline"
              spacing={0}
              aria-label="View"
              value={[view]}
              // a click on the view that is already chosen would leave none: keep it
              onValueChange={(chosen) => {
                const next = chosen[0];
                const found = choices.find((one) => one.value === next);
                if (found !== undefined) {
                  onView(found.value);
                }
              }}
            >
              {choices.map((one) => (
                <ToggleGroupItem key={one.value} value={one.value} aria-label={one.label} title={one.label}>
                  {one.value === "list" ? <ListIcon aria-hidden="true" /> : one.value === "board" ? <KanbanIcon aria-hidden="true" /> : <LayoutGridIcon aria-hidden="true" />}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
          {onRefresh === undefined ? null : (
            <Button type="button" variant="outline" size="icon" disabled={refreshing} aria-label={`Refresh ${noun}`} title={`Refresh ${noun}`} onClick={onRefresh}>
              <RefreshCwIcon className={refreshing ? "animate-spin" : undefined} aria-hidden="true" />
            </Button>
          )}
          {extra}
          {newLabel === undefined || onNew === undefined ? null : (
            <Button type="button" disabled={newDisabled} title={newDisabled ? newHint : undefined} onClick={onNew}>
              <PlusIcon aria-hidden="true" data-icon="inline-start" />
              {newLabel}
            </Button>
          )}
        </div>
      </div>
      {filters === undefined ? null : <div className="flex h-(--chrome-height) shrink-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] [&>*]:shrink-0 [&_button]:h-(--chrome-control-height) [&_select[data-slot=native-select]]:h-(--chrome-control-height)" role="group" aria-label={`Filters for the ${noun}`}>{filters}</div>}
    </div>
  );
}

/** One filter: a choice of one among a few values (the first is "all"). A click on the chosen value keeps it. */
export function FilterGroup<T extends string>({ label, options, value, onChange }: { readonly label: string; readonly options: readonly { readonly value: T; readonly label: string }[]; readonly value: T; readonly onChange: (value: T) => void }) {
  return (
    <ToggleGroup
      variant="outline"
      size="sm"
      spacing={0}
      aria-label={label}
      value={[value]}
      onValueChange={(chosen) => {
        const next = options.find((option) => option.value === chosen[0]);
        if (next !== undefined) {
          onChange(next.value);
        }
      }}
    >
      {options.map((option) => (
        <ToggleGroupItem key={option.value} value={option.value}>
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
