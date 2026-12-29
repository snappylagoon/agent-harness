import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { Button } from "@/components/ui/button";
import { Link } from "../router/Router";
import { recordCrash } from "./Crashes";
import { getActions } from "./Session";
import { ownerOf } from "./Slots";


export const EXTENSIONS_ROUTE = "/settings?tab=extensions";

type Props = {
  readonly id: string;
  readonly reason: string;
  readonly crashed?: boolean;
};

export function EntryPlaceholder({ id, reason, crashed = false }: Props) {
  const owner = ownerOf(id) ?? id;
  // One crash is counted once: the effect runs again when a hidden chat is shown.
  const recorded = useRef<string | null>(null);
  useEffect(() => {
    if (crashed && recorded.current !== id) {
      recorded.current = id;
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
