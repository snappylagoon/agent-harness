import { ChevronDownIcon } from "lucide-react";
import { Suspense, lazy } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Item } from "@/components/ui/item";
import { panelNote } from "./QueueMachines";
import type { UseQueue } from "./useQueue";

const QueuePanel = lazy(() => import("./QueuePanel"));

export type QueueMenuProps = {
  readonly queue: UseQueue;
  readonly running: boolean;
  readonly onEdit: (requestId: string) => void;
  /** Independent presentation preference; /queue expands it without opening a popup. */
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
};

// No entries: absent. Entries arrive: expanded by default. Toggle collapses or expands;
// /queue expands; a picker temporarily hides the card without changing its expansion.
// Row actions, failures and edit locks remain owned by useQueue and QueueMachines.
export function QueueMenu({ queue, running, onEdit, open, onOpenChange }: QueueMenuProps) {
  if (queue.depth === 0) return null;
  const note = panelNote(queue.mode, running);
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <Item variant="outline" className="flex-col flex-nowrap items-stretch gap-1 rounded-(--composer-radius) bg-muted/40" render={<section aria-label="Queued messages" data-slot="queue-card" />}>
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="shrink-0 text-sm font-medium">Queued Messages</h3>
          <Badge variant="secondary" aria-live="polite">{queue.depth}</Badge>
          <p data-slot="queue-note" role={note === null ? undefined : "status"} className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={note ?? undefined}>
            {note ?? (running ? "Sends after agent finishes working" : "Waiting to send")}
          </p>
          <CollapsibleTrigger render={<Button type="button" variant="ghost" size="icon-xs" aria-label={`Queued messages (${queue.depth})`} />}>
            <ChevronDownIcon className={open ? "rotate-180" : undefined} />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          <Suspense fallback={null}>
            <QueuePanel queue={queue} onEdit={onEdit} />
          </Suspense>
        </CollapsibleContent>
      </Item>
    </Collapsible>
  );
}
