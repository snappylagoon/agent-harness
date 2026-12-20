import { Columns2Icon } from "lucide-react";

import { notifyInfo } from "../../lib/Toast";
import { MAX_GRID_CELLS, skippedMessage } from "./SplitGrid";
import { openSessionsBeside } from "./useDockKeys";

export function OpenSessionsBesideButton({ name, sessionIds }: { readonly name: string; readonly sessionIds: readonly string[] }) {
  const skipped = skippedMessage(Math.max(0, new Set(sessionIds).size - MAX_GRID_CELLS));
  const open = (): void => {
    if (skipped !== null) notifyInfo(skipped);
    openSessionsBeside(sessionIds);
  };
  return (
    <button type="button" aria-label={`Open ${name} beside the lead`} title={skipped === null ? "Open beside the lead" : `Open beside the lead (the first ${MAX_GRID_CELLS} only)`} onClick={open} className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
      <Columns2Icon aria-hidden className="size-3.5" />
    </button>
  );
}
