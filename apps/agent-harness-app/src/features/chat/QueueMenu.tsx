import { ListIcon } from "lucide-react";
import { Suspense, lazy } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { UseQueue } from "./useQueue";

// The "Queue (n)" button above the composer, shown only while something waits, and the menu it opens (QueuePanel, loaded on first open).
// Edit closes the menu: the message goes into the composer, and the person reopens the menu to see the lock.

const QueuePanel = lazy(() => import("./QueuePanel"));

export type QueueMenuProps = {
  readonly queue: UseQueue;
  readonly running: boolean;
  readonly onEdit: (requestId: string) => void;
  /** The menu is open: the composer owns this, so `/queue` can open it. */
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
};

export function QueueMenu({ queue, running, onEdit, open, onOpenChange }: QueueMenuProps) {
  if (queue.depth === 0) {
    return null;
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={<Button type="button" variant="outline" size="xs" data-slot="queue-button" />}>
        <ListIcon data-icon="inline-start" />
        {`Queue (${queue.depth})`}
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-96 max-w-[calc(100vw-2rem)]" aria-label="Queue">
        <Suspense fallback={null}>
          <QueuePanel
            queue={queue}
            mode={queue.mode}
            running={running}
            onEdit={(requestId) => {
              onOpenChange(false);
              onEdit(requestId);
            }}
          />
        </Suspense>
      </PopoverContent>
    </Popover>
  );
}
