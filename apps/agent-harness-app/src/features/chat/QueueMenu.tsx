import { ChevronDownIcon } from "lucide-react";
import { Suspense, lazy, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Item } from "@/components/ui/item";
import { TooltipGroup } from "../sidebar/Tip";
import { panelNote } from "./QueueMachines";
import { queueTimingNote, resultsOnly } from "./QueueUpdates";
import type { UseQueue } from "./useQueue";

const QueuePanel = lazy(() => import("./QueuePanel"));

export type QueueMenuProps = {
  readonly queue: UseQueue;
  readonly running: boolean;
  readonly onEdit: (requestId: string) => void;
};

export function QueueMenu(props: QueueMenuProps) {
  const { queue } = props;
  if (queue.total === 0) return null;
  return (
    <TooltipGroup>
      <div className="min-w-0 divide-y p-1">
        {queue.depth > 0 && <QueueCard {...props} />}
        {queue.updates?.length > 0 && <QueueCard {...props} updates={queue.updates} />}
      </div>
    </TooltipGroup>
  );
}

function QueueCard({ queue, running, onEdit, updates }: QueueMenuProps & { updates?: UseQueue["updates"] }) {
  const [open, onOpenChange] = useState(!updates || updates.length <= 8);
  const results = updates && resultsOnly(updates);
  const title = updates ? (results ? "Agent results" : "Internal updates") : "Queued Messages";
  const label = updates ? title : "Queued messages";
  const count = updates?.length ?? queue.depth;
  const toggleLabel = `${label} (${count})`;
  const note = updates ? null : panelNote(queue.mode, running);
  const timing = updates
    ? results && count > 1 ? "Compatible results are processed in batches" : "Delivered automatically"
    : queueTimingNote(queue, running);
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <Item className="flex-col flex-nowrap items-stretch gap-1 rounded-none p-2" render={<section aria-label={label} data-slot="queue-card" />}>
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="shrink-0 text-sm font-medium">{title}</h3>
          <Badge variant="secondary" aria-live="polite">{count}</Badge>
          <p data-slot="queue-note" role={note === null ? undefined : "status"} className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={note ?? undefined}>
            {note ?? timing}
          </p>
          <CollapsibleTrigger render={<Button type="button" variant="ghost" size="icon-xs" aria-label={toggleLabel} />}>
            <ChevronDownIcon className={open ? "rotate-180" : undefined} />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          <Suspense fallback={null}>
            <QueuePanel queue={queue} onEdit={onEdit} updates={updates} />
          </Suspense>
        </CollapsibleContent>
      </Item>
    </Collapsible>
  );
}
