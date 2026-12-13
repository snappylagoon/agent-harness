import { TriangleAlertIcon } from "lucide-react";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { Link } from "../router/Router";
import { recordCrash } from "./Crashes";
import { getActions } from "./Session";
import { ownerOf } from "./Slots";

// What shows in place of a plugin's entry that could not be built or that threw while rendering (docs/specs/UI_PLUGINS_PLAN.md, 4.1 "A visible
// failure"): small, naming the plugin that supplies it, with a way to try again and a link to the page that manages plugins. Never silent.

export const EXTENSIONS_ROUTE = "/settings?tab=extensions";

type Props = {
  /** The entry's id (`<owner>/<id>`). */
  readonly id: string;
  /** Why: "could not be built", or the message of the error it threw. */
  readonly reason: string;
  /** The entry threw while rendering: count it (three crashes turn the plugin off). */
  readonly crashed?: boolean;
};

export function EntryPlaceholder({ id, reason, crashed = false }: Props) {
  const owner = ownerOf(id) ?? id;
  useEffect(() => {
    if (crashed) {
      recordCrash(id);
    }
  }, [crashed, id]);
  return (
    <div role="status" data-ui-placeholder={owner} data-entry={id} className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-destructive/50 px-2 py-1 text-xs text-muted-foreground">
      <TriangleAlertIcon className="size-3.5 text-destructive" aria-hidden />
      <span>
        Plugin <strong>{owner}</strong> could not show an entry: {reason}
      </span>
      <Button type="button" variant="outline" size="xs" onClick={() => getActions()?.retry()}>
        Retry
      </Button>
      <Link to={EXTENSIONS_ROUTE} className="underline underline-offset-2">
        Extensions
      </Link>
    </div>
  );
}
