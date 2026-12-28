import { ArrowUpRightIcon, GripVerticalIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import type { DragEvent, KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { MessageAttachmentCard } from "../attachments/MessageAttachmentCard";
import { attachmentsOf, referencesOf } from "../attachments/MessageAttachments";
import type { Dict } from "../../lib/Json";
import { Tip } from "../sidebar/Tip";
import { UserText } from "./UserMessageBubble";
import { SortKind, actionsOf } from "./QueueMachines";
import { updateOf } from "./QueueUpdates";
import { textOfEntry } from "./useQueue";
import type { QueueItem, UseQueue } from "./useQueue";


export type QueuePanelProps = {
  readonly updates?: readonly QueueItem[] | undefined;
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
  const update = updateOf(item.entry);
  const off = actionsOf(item.ui) === "disabled";
  const delivery = item.entry.delivery ?? null;
  const held = delivery !== null;
  const attemptId = delivery?.attemptId ?? null;
  const resolvable = update === null && delivery !== null && delivery.state === "uncertain" && attemptId !== null;
  const [confirming, setConfirming] = useState(false);
  const sortable = update === null && steerable && !held && place.items.length >= 2;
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
      data-origin={update?.origin.kind}
      data-outcome={update?.outcome ?? undefined}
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
          {update === null ? (
            <p className="line-clamp-2 whitespace-pre-wrap break-words text-sm">
              <UserText text={textOfEntry(item.entry)} references={referencesOf(content)} attachments={attachments} />
            </p>
          ) : (
            <>
              <p className="line-clamp-2 whitespace-pre-wrap break-words text-sm" data-slot="queue-update">
                <span className="font-medium">{update.label}{update.outcomeLabel === null ? "" : ` · ${update.outcomeLabel}`}</span>
                {update.summary === "" ? null : <span> — {update.summary}</span>}
              </p>
              <p className="text-xs text-muted-foreground" data-slot="queue-update-timing">{update.timing}</p>
            </>
          )}
          {update !== null || attachments.length === 0 ? null : (
            <div role="group" aria-label="Attachments" className="flex flex-wrap items-end gap-2">
              {attachments.map((attachment, at) => <MessageAttachmentCard key={`${attachment.fileId}:${at}`} attachment={attachment} presentation="row" />)}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {update !== null ? null : held ? (
            resolvable ? (
              <>
                <Tip label="Dismiss without resending">
                  <Button type="button" variant="ghost" size="sm" aria-label="Dismiss uncertain message" disabled={off} onClick={() => void queue.dismiss(id, attemptId!)}>
                    Dismiss
                  </Button>
                </Tip>
                <Tip label="Review before resending">
                  <Button type="button" variant="ghost" size="sm" aria-label="Resend message" disabled={off} onClick={() => setConfirming(true)}>
                    Resend
                  </Button>
                </Tip>
              </>
            ) : null
          ) : (
            <>
              {steerable ? (
                <Tip label="Edit">
                  <Button type="button" variant="ghost" size="icon-xs" aria-label="Edit message" disabled={off} onClick={() => onEdit(id)}>
                    <PencilIcon />
                  </Button>
                </Tip>
              ) : null}
              <Tip label="Delete">
                <Button type="button" variant="ghost" size="icon-xs" aria-label="Delete message" disabled={off} onClick={() => void queue.remove(id)}>
                  <Trash2Icon />
                </Button>
              </Tip>
              {steerable ? (
                <Tip label="Steer: stop the running command and answer now">
                  <Button type="button" variant="ghost" size="xs" aria-label="Steer message" disabled={off} onClick={() => void queue.steer(id)}>
                    <ArrowUpRightIcon /> Steer
                  </Button>
                </Tip>
              ) : null}
            </>
          )}
        </div>
      </div>
      {update === null && held ? (
        <p role="status" className="text-xs text-muted-foreground">
          {resolvable ? "Delivery is uncertain: dismiss it or confirm a resend." : "Delivery is held while its outcome is confirmed."}
        </p>
      ) : null}
      {confirming && resolvable ? (
        <div role="alertdialog" aria-label="Confirm resend" className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">This message may already have been delivered. Resend it anyway?</p>
          <Tip label="Cancel resend">
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </Tip>
          <Tip label="Send this message again">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setConfirming(false);
                void queue.resend(id, attemptId!);
              }}
            >
              Resend anyway
            </Button>
          </Tip>
        </div>
      ) : null}
      {item.failure === null ? null : (
        <p role="status" className="text-xs text-muted-foreground">
          {item.failure}
        </p>
      )}
    </li>
  );
}

function Group({ title, items, steerable, queue, onEdit, hideHeading = false }: { title: string; items: readonly QueueItem[]; steerable: boolean; queue: UseQueue; onEdit: (requestId: string) => void; hideHeading?: boolean }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <section aria-label={hideHeading ? undefined : title} className="flex flex-col">
      {hideHeading ? null : <h3 className={steerable && queue.steering.length === 0 ? "sr-only" : "text-xs font-medium text-muted-foreground"}>{title}</h3>}
      <ul className="divide-y">
        {items.map((item, index) => (
          <Row key={item.entry.id} item={item} steerable={steerable} queue={queue} onEdit={onEdit} place={{ index, items }} />
        ))}
      </ul>
    </section>
  );
}

export default function QueuePanel({ queue, onEdit, updates }: QueuePanelProps) {
  const [visible, setVisible] = useState(8);
  if (updates) {
    return (
      <div className="flex flex-col gap-2">
        <Group title="Internal updates" items={updates.slice(0, visible)} steerable={false} queue={queue} onEdit={onEdit} hideHeading />
        {updates.length > visible && (
          <Button type="button" variant="ghost" size="sm" onClick={() => setVisible(n => n + 8)}>Show more updates</Button>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <Group title="Steering (said right away)" items={queue.steering} steerable={false} queue={queue} onEdit={onEdit} />
      <Group title="Queued (next turns)" items={queue.queued} steerable queue={queue} onEdit={onEdit} />
    </div>
  );
}
