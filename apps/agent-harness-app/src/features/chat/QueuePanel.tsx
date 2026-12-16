import { CornerUpRightIcon, PencilIcon, Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tip } from "../sidebar/Tip";
import { panelNote, actionsOf } from "./QueueMachines";
import type { PanelMode } from "./QueueMachines";
import { textOfEntry } from "./useQueue";
import type { QueueItem, UseQueue } from "./useQueue";

// The queue menu's body (lazy: it loads when the menu first opens): the note about a locked or paused queue, and two groups. Steering is what the
// running turn applies at its next step; Queued is what becomes the next turns. Each item is a two-line preview with its buttons to the right:
// Steer, Edit and Delete for a queued message; Delete only for a steering one (a steer is taken back and said again, never edited).

export type QueuePanelProps = {
  readonly queue: UseQueue;
  readonly mode: PanelMode;
  readonly running: boolean;
  readonly onEdit: (requestId: string) => void;
};

function Row({ item, steerable, queue, onEdit }: { item: QueueItem; steerable: boolean; queue: UseQueue; onEdit: (requestId: string) => void }) {
  const id = item.entry.id;
  const off = actionsOf(item.ui) === "disabled";
  return (
    <li data-slot="queue-item" data-request={id} data-state={item.ui.kind} aria-busy={item.ui.kind === "promoting" || item.ui.kind === "deleting" ? true : undefined} className="flex flex-col gap-1 py-2">
      <div className="flex items-start gap-2">
        <p className="line-clamp-2 min-w-0 flex-1 whitespace-pre-wrap break-words text-sm">{textOfEntry(item.entry)}</p>
        <div className="flex shrink-0 items-center gap-0.5">
          {steerable ? (
            <>
              <Tip label="Steer: stop the running command and answer now">
                <Button type="button" variant="ghost" size="icon-xs" aria-label="Steer message" disabled={off} onClick={() => void queue.steer(id)}>
                  <CornerUpRightIcon />
                </Button>
              </Tip>
              <Tip label="Edit">
                <Button type="button" variant="ghost" size="icon-xs" aria-label="Edit message" disabled={off} onClick={() => onEdit(id)}>
                  <PencilIcon />
                </Button>
              </Tip>
            </>
          ) : null}
          <Tip label="Delete">
            <Button type="button" variant="ghost" size="icon-xs" aria-label="Delete message" disabled={off} onClick={() => void queue.remove(id)}>
              <Trash2Icon />
            </Button>
          </Tip>
        </div>
      </div>
      {item.failure === null ? null : (
        <p role="status" className="text-xs text-muted-foreground">
          {item.failure}
        </p>
      )}
    </li>
  );
}

function Group({ title, items, steerable, queue, onEdit }: { title: string; items: readonly QueueItem[]; steerable: boolean; queue: UseQueue; onEdit: (requestId: string) => void }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <section aria-label={title} className="flex flex-col">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <ul className="divide-y">
        {items.map((item) => (
          <Row key={item.entry.id} item={item} steerable={steerable} queue={queue} onEdit={onEdit} />
        ))}
      </ul>
    </section>
  );
}

export default function QueuePanel({ queue, mode, running, onEdit }: QueuePanelProps) {
  const note = panelNote(mode, running);
  return (
    <div className="flex max-h-80 flex-col gap-2 overflow-y-auto">
      {note === null ? null : (
        <p role="status" data-slot="queue-note" className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
          {note}
        </p>
      )}
      <Group title="Steering (said right away)" items={queue.steering} steerable={false} queue={queue} onEdit={onEdit} />
      <Group title="Queued (next turns)" items={queue.queued} steerable queue={queue} onEdit={onEdit} />
    </div>
  );
}
