import { Input } from "@/components/ui/input";

import { SessionsView } from "../operations/View";
import { SessionsViewToggle } from "./OperationsView";

export const SEARCHABLE_VIEWS: ReadonlySet<SessionsView> = new Set([SessionsView.General, SessionsView.Memory, SessionsView.Compaction, SessionsView.Operations]);

export const searchable = (view: SessionsView): boolean => SEARCHABLE_VIEWS.has(view);

/** Stays at the top of the page while the settings scroll: the views and a search over every setting. */
export function SessionsHeader({
  address,
  view,
  operator,
  query,
  onQuery,
}: {
  address: string;
  view: SessionsView;
  operator: boolean;
  query: string;
  onQuery: (next: string) => void;
}) {
  return (
    <div data-slot="sessions-header" className="sticky -top-6 z-20 -mx-1 -mt-6 flex flex-col gap-2 bg-background px-1 pb-3 pt-6">
      <div className="flex flex-wrap items-center gap-3">
        <SessionsViewToggle address={address} view={view} operator={operator} />
        {searchable(view) ? (
          <Input
            type="search"
            aria-label="Search session settings"
            placeholder="Search all session settings"
            className="h-(--chrome-control-height) w-64 max-w-full"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onQuery("");
            }}
          />
        ) : null}
      </div>
      <div aria-hidden data-slot="sessions-header-feather" className="pointer-events-none absolute inset-x-0 top-full h-4 bg-gradient-to-b from-background to-transparent" />
    </div>
  );
}
