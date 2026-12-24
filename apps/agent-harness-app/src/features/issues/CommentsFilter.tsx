import { Button } from "@/components/ui/button";

import { PrFilter, filterLabel } from "../git/PrTabState";

const FILTERS: readonly PrFilter[] = [PrFilter.All, PrFilter.Humans, PrFilter.Bots];

/** The All | Humans | Bots bar above a list of comments (pull requests and issues). */
export function CommentsFilter({ value, counts, onChange }: {
  readonly value: PrFilter;
  readonly counts: Readonly<Record<PrFilter, number>>;
  readonly onChange: (filter: PrFilter) => void;
}) {
  return (
    <div role="group" aria-label="Comment filter" className="flex h-(--chrome-height) min-w-0 items-center gap-1 overflow-x-auto px-2 whitespace-nowrap">
      {FILTERS.map((one) => (
        <Button key={one} type="button" size="xs" className="h-(--chrome-control-height) shrink-0" variant={value === one ? "secondary" : "ghost"} aria-pressed={value === one} onClick={() => onChange(one)}>
          {filterLabel(one)} {counts[one]}
        </Button>
      ))}
    </div>
  );
}
