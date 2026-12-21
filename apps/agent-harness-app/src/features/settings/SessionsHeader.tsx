import { Input } from "@/components/ui/input";

import { SessionsView } from "../operations/View";
import { SessionsViewToggle, VIEW_LABEL } from "./OperationsView";

export const SEARCHABLE_VIEWS: ReadonlySet<SessionsView> = new Set([SessionsView.General, SessionsView.MemoryCompaction, SessionsView.Operations]);

export const searchable = (view: SessionsView): boolean => SEARCHABLE_VIEWS.has(view);

/** Stays at the top of the page while the settings scroll: where you are, the views, and a search over every setting. */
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
  const searching = query.trim() !== "" && searchable(view);
  return (
    <div data-slot="sessions-header" className="sticky top-0 z-20 -mx-1 -mt-6 flex flex-col gap-2 border-b bg-background px-1 pb-3 pt-4">
      <nav aria-label="Where you are" className="flex min-w-0 items-center gap-1.5 text-sm">
        <span className="shrink-0 text-muted-foreground">Settings</span>
        <span aria-hidden className="text-muted-foreground">/</span>
        <span className="shrink-0 text-muted-foreground">Sessions</span>
        <span aria-hidden className="text-muted-foreground">/</span>
        <h2 className="truncate font-semibold" data-slot="sessions-header-title">{searching ? "Search results" : VIEW_LABEL[view]}</h2>
      </nav>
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
    </div>
  );
}
