import { KanbanIcon, LayoutGridIcon, ListIcon, PlusIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { useState } from "react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { COLLECTION_VIEWS, readView, writeView } from "./Collection";
import type { CollectionView } from "./Collection";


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
  filtersInline = false,
  extra,
}: {
  readonly noun: string;
  readonly search: string;
  readonly onSearch: (text: string) => void;
  readonly view?: V;
  readonly onView?: (view: V) => void;
  readonly views?: readonly { readonly value: V; readonly label: string }[];
  readonly newLabel?: string;
  readonly onNew?: () => void;
  readonly newDisabled?: boolean;
  readonly newHint?: string;
  readonly onRefresh?: () => void;
  readonly refreshing?: boolean;
  readonly filters?: ReactNode;
  /** Draw the filters in the row of the search, not in a row of their own. */
  readonly filtersInline?: boolean;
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
        {filters === undefined || !filtersInline ? null : <div className="flex shrink-0 items-center gap-2 [&>*]:shrink-0" role="group" aria-label={`Filters for the ${noun}`}>{filters}</div>}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {view === undefined || onView === undefined ? null : (
            <ToggleGroup
              variant="outline"
              spacing={0}
              aria-label="View"
              value={[view]}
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
              <Spinner decorative icon={RefreshCwIcon} spinning={refreshing} />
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
      {filters === undefined || filtersInline ? null : <div className="flex h-(--chrome-height) shrink-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] [&>*]:shrink-0 [&_button]:h-(--chrome-control-height)" role="group" aria-label={`Filters for the ${noun}`}>{filters}</div>}
    </div>
  );
}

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
