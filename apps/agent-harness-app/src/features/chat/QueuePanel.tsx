import { ArrowRightIcon, GripVerticalIcon, PencilIcon, Trash2Icon } from "lucide-react";
import type { DragEvent, KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { MessageAttachmentCard } from "../attachments/MessageAttachmentCard";
import { attachmentsOf, referencesOf } from "../attachments/MessageAttachments";
import type { Dict } from "../../lib/Json";
import { Tip } from "../sidebar/Tip";
import { UserText } from "./UserMessageBubble";
import { SortKind, actionsOf } from "./QueueMachines";
import { textOfEntry } from "./useQueue";
import type { QueueItem, UseQueue } from "./useQueue";


export type QueuePanelProps = {
  readonly queue: UseQueue;
  readonly onEdit: (requestId: string) => void;
};

/** A custom type: the message box does not take a dragged row as text. */
const DRAG_TYPE = "application/x-agent-harness-queued-message";

type Place = { readonly index: number; readonly items: readonly QueueItem[] };

function Row({ item, steerable, queue, onEdit, place }: { item: QueueItem; steerable: boolean; queue: UseQueue; onEdit: (requestId: string) => void; place: Place }) {
  const id = item.entry.id;
  const content = item.entry.content as unknown as Dict;
  const attachments = attachmentsOf(content);
  const off = actionsOf(item.ui) === "disabled";
  const sortable = steerable && place.items.length >= 2;
  const dragging = queue.sort.kind === SortKind.Dragging;
  const next = place.items[place.index + 1]?.entry.id ?? null;
  const over = queue.sort.kind === SortKind.Dragging ? queue.sort.over : null;
  const drop = over === null ? undefined : over.before === id ? "before" : over.before === null && next === null && place.index === place.items.length - 1 ? "after" : undefined;

  const beforeOf = (event: DragEvent<HTMLElement>): string | null => {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2 ? id : next;
  };
  const accepts = (event: DragEvent<HTMLElement>): boolean => dragging && event.dataTransfer.types.includes(DRAG_TYPE);
  const keyMove = (event: KeyboardEvent<HTMLElement>): void => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) {
      return;
    }
    event.preventDefault();
    const before = event.key === "ArrowUp" ? place.items[place.index - 1]?.entry.id : (place.items[place.index + 2]?.entry.id ?? null);
    if (before !== undefined) {
      void queue.move(id, before);
    }
  };

  return (
    <li
      data-slot="queue-item"
      data-request={id}
      data-state={item.ui.kind}
      data-dragging={dragging && queue.sort.requestId === id ? "" : undefined}
      data-drop={drop}
      aria-busy={item.ui.kind === "promoting" || item.ui.kind === "deleting" ? true : undefined}
      className="flex flex-col gap-1 py-2 data-[dragging]:opacity-50 data-[drop=after]:shadow-[inset_0_-2px_0_0_var(--primary)] data-[drop=before]:shadow-[inset_0_2px_0_0_var(--primary)]"
      onDragOver={sortable ? (event) => {
        if (accepts(event)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          queue.dragOver(beforeOf(event));
        }
      } : undefined}
      onDrop={sortable ? (event) => {
        if (accepts(event)) {
          event.preventDefault();
          void queue.drop(beforeOf(event));
        }
      } : undefined}
    >
      <div className="flex items-start gap-2">
        {sortable ? (
          <Tip label="Move (drag, or Alt+Up and Alt+Down)">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Move message"
              className="cursor-grab"
              disabled={!queue.sortable}
              draggable={queue.sortable}
              onKeyDown={keyMove}
              onDragStart={(event) => {
                event.dataTransfer.setData(DRAG_TYPE, id);
                event.dataTransfer.effectAllowed = "move";
                const row = event.currentTarget.closest("li");
                if (row !== null) {
                  event.dataTransfer.setDragImage(row, 8, 8);
                }
                queue.dragStart(id);
              }}
              onDragEnd={queue.dragEnd}
            >
              <GripVerticalIcon />
            </Button>
          </Tip>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="line-clamp-2 whitespace-pre-wrap break-words text-sm">
            <UserText text={textOfEntry(item.entry)} references={referencesOf(content)} attachments={attachments} />
          </p>
          {attachments.length === 0 ? null : (
            <div role="group" aria-label="Attachments" className="flex flex-wrap items-end gap-2">
              {attachments.map((attachment, at) => <MessageAttachmentCard key={`${attachment.fileId}:${at}`} attachment={attachment} presentation="row" />)}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {steerable ? (
            <>
              <Tip label="Steer: stop the running command and answer now">
                <Button type="button" variant="ghost" size="icon-xs" aria-label="Steer message" disabled={off} onClick={() => void queue.steer(id)}>
                  <ArrowRightIcon />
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
      <h3 className={steerable && queue.steering.length === 0 ? "sr-only" : "text-xs font-medium text-muted-foreground"}>{title}</h3>
      <ul className="divide-y">
        {items.map((item, index) => (
          <Row key={item.entry.id} item={item} steerable={steerable} queue={queue} onEdit={onEdit} place={{ index, items }} />
        ))}
      </ul>
    </section>
  );
}

export default function QueuePanel({ queue, onEdit }: QueuePanelProps) {
  return (
    <div className="flex max-h-80 flex-col gap-2 overflow-y-auto">
      <Group title="Steering (said right away)" items={queue.steering} steerable={false} queue={queue} onEdit={onEdit} />
      <Group title="Queued (next turns)" items={queue.queued} steerable queue={queue} onEdit={onEdit} />
    </div>
  );
}
