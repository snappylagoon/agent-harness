import { FileCodeIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { SessionsView } from "../operations/View";
import { SETTINGS_VIEWS } from "../operations/ViewScopes";
import { SessionsViewToggle } from "./OperationsView";

export const SEARCHABLE_VIEWS: ReadonlySet<SessionsView> = new Set(SETTINGS_VIEWS);

export const searchable = (view: SessionsView): boolean => SEARCHABLE_VIEWS.has(view);

/** Stays at the top of the page while the settings scroll. Row one: the tabs, and the YAML switch at the right. Row two, on the tabs that edit a session type: a search over every setting, the type and its history. */
export function SessionsHeader({
  address,
  view,
  operator,
  query,
  onQuery,
  yaml,
  onYaml,
  typePicker,
}: {
  address: string;
  view: SessionsView;
  operator: boolean;
  query: string;
  onQuery: (next: string) => void;
  yaml: boolean;
  onYaml: (next: boolean) => void;
  typePicker?: ReactNode;
}) {
  const edits = searchable(view);
  return (
    <div data-slot="sessions-header" className="sticky -top-6 z-20 -mx-1 -mt-6 flex flex-col gap-2 bg-background px-1 pb-3 pt-6">
      <div className="flex items-center gap-3">
        <SessionsViewToggle address={address} view={view} operator={operator} />
        {edits ? (
          <Button type="button" variant="outline" aria-pressed={yaml} data-state={yaml ? "on" : "off"} className="ml-auto h-(--chrome-control-height) shrink-0 gap-1.5 aria-pressed:bg-muted" onClick={() => onYaml(!yaml)}>
            <FileCodeIcon aria-hidden />
            YAML
          </Button>
        ) : null}
      </div>
      {edits ? (
        <div className="flex flex-wrap items-center gap-3">
          {yaml ? null : (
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
          )}
          {typePicker}
        </div>
      ) : null}
      <div aria-hidden data-slot="sessions-header-feather" className="pointer-events-none absolute inset-x-0 top-full h-4 bg-gradient-to-b from-background to-transparent" />
    </div>
  );
}
