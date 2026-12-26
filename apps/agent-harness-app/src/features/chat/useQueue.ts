import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer, useState } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";

import { textOfEntry } from "./QueueUpdates";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError, notifyInfo } from "../../lib/Toast";
import { FailReason, ItemEventType, ItemKind, PanelKind, SORT_IDLE, SortEventType, SortKind, failureText, itemStateIn, moveFailure, panelModeOf, reasonOf, reorder, sortTransition, sortableOf, transitions } from "./QueueMachines";
import type { PanelMode, QueueItemEvent, QueueItemUi, SortState } from "./QueueMachines";
import { messageOf } from "../../lib/Errors";


export type QueueEntry = Awaited<ReturnType<AgentClient["turns"]["queue"]["list"]>>["items"][number];

export const queueTiming = { renewMs: 30_000 };

export { textOfEntry };

type Local = { readonly ui: QueueItemUi; readonly detail: string };
type LocalAction = { readonly id: string; readonly event: QueueItemEvent; readonly detail?: string };
type LocalMap = Readonly<Record<string, Local>>;

const QUEUED: Local = { ui: { kind: ItemKind.Queued }, detail: "" };

function reduceLocal(map: LocalMap, action: LocalAction): LocalMap {
  const before = map[action.id] ?? QUEUED;
  const ui = transitions(before.ui, action.event);
  return { ...map, [action.id]: { ui, detail: action.detail ?? before.detail } };
}

export type QueueItem = {
  readonly entry: QueueEntry;
  readonly ui: QueueItemUi;
  readonly failure: string | null;
};

export type EditStarted = { readonly requestId: string; readonly leaseId: string; readonly text: string };

export type UseQueue = {
  readonly steering: readonly QueueItem[];
  readonly queued: readonly QueueItem[];
  readonly updates: readonly QueueItem[];
  /** Messages written by the person: steering and next-turn messages. */
  readonly depth: number;
  /** Every waiting item, including host-authored updates. */
  readonly total: number;
  readonly mode: PanelMode;
  readonly sort: SortState;
  readonly sortable: boolean;
  readonly dragStart: (requestId: string) => void;
  readonly dragOver: (before: string | null) => void;
  readonly dragEnd: () => void;
  readonly drop: (before: string | null) => Promise<void>;
  readonly move: (requestId: string, before: string | null) => Promise<void>;
  readonly steer: (requestId: string) => Promise<void>;
  readonly remove: (requestId: string) => Promise<void>;
  readonly beginEdit: (requestId: string) => Promise<EditStarted | null>;
  readonly renew: (requestId: string, leaseId: string) => Promise<void>;
  readonly commit: (requestId: string, leaseId: string, text: string, options?: { readonly steer?: boolean }) => Promise<void>;
  readonly cancel: (requestId: string, leaseId: string) => Promise<void>;
  readonly dismiss: (requestId: string, attemptId: string) => Promise<void>;
  readonly resend: (requestId: string, attemptId: string) => Promise<void>;
};

export function useQueue(sessionId: string | null, options: { readonly editing: { readonly requestId: string; readonly leaseId: string } | null }): UseQueue {
  const client = useClient();
  const queries = useQueryClient();
  const [local, apply] = useReducer(reduceLocal, {});
  const [beginning, setBeginning] = useState<string | null>(null);
  const [sort, dispatchSort] = useReducer(sortTransition, SORT_IDLE);

  const list = useQuery({
    queryKey: keys.sessions.queue(sessionId ?? ""),
    queryFn: () => client.turns.queue.list({ sessionId: sessionId ?? "" }),
    enabled: sessionId !== null,
  });

  const refresh = useCallback(async (): Promise<void> => {
    if (sessionId !== null) {
      await queries.invalidateQueries({ queryKey: keys.sessions.queue(sessionId) });
    }
  }, [queries, sessionId]);
  const refreshAfter = useCallback((): Promise<void> => refresh().catch(() => undefined), [refresh]);

  const items = list.data?.items ?? [];

  const leased = items.find((item) => item.lease !== null) ?? null;
  const mode = panelModeOf({ editing: options.editing, beginning, lease: leased === null ? null : { requestId: leased.id } });
  const itemOf = (entry: QueueEntry): QueueItem => {
    const own = local[entry.id] ?? QUEUED;
    const ui = itemStateIn(own.ui, mode, entry.id);
    return { entry, ui, failure: ui.kind === ItemKind.Failed ? failureText(ui.reason, own.detail) : null };
  };
  const waiting = items.filter((item) => item.state === "queued");
  const updates = waiting.filter((item) => item.origin !== null && item.origin !== undefined).map(itemOf);
  const person = waiting.filter((item) => item.origin === null || item.origin === undefined);
  const steering = person.filter((item) => item.kind === "steer").map(itemOf);
  const serverQueued = person.filter((item) => item.kind === "message").map(itemOf);
  const ids = serverQueued.map((item) => item.entry.id);
  const queued = sort.kind === SortKind.Saving ? [...serverQueued].sort((a, b) => rank(sort.order, a.entry.id) - rank(sort.order, b.entry.id)) : serverQueued;
  const editing = mode.kind !== PanelKind.Idle;
  const sortable = sortableOf(sort, { editing, count: ids.length });
  const idsKey = ids.join(",");
  useEffect(() => {
    dispatchSort({ type: SortEventType.Sync, ids: idsKey === "" ? [] : idsKey.split(","), editing });
  }, [idsKey, editing]);

  const refused = (id: string, error: unknown): void => {
    apply({ id, event: { type: ItemEventType.Refused, reason: reasonOf(error) }, detail: messageOf(error) });
  };

  const steer = async (requestId: string): Promise<void> => {
    if (sessionId === null) {
      return;
    }
    apply({ id: requestId, event: { type: ItemEventType.Steer } });
    try {
      await client.turns.queue.promote({ sessionId, requestId });
      apply({ id: requestId, event: { type: ItemEventType.Promoted } });
    } catch (error) {
      refused(requestId, error);
    }
    await refresh();
  };

  const remove = async (requestId: string): Promise<void> => {
    if (sessionId === null) {
      return;
    }
    apply({ id: requestId, event: { type: ItemEventType.Delete } });
    try {
      const out = await client.turns.queue.withdraw({ sessionId, requestId });
      apply(out.withdrawn ? { id: requestId, event: { type: ItemEventType.Deleted } } : { id: requestId, event: { type: ItemEventType.Refused, reason: FailReason.Gone }, detail: "" });
    } catch (error) {
      refused(requestId, error);
    }
    await refresh();
  };

  const resolveDelivery = async (requestId: string, attemptId: string, resolution: "dismissed" | "resent"): Promise<void> => {
    if (sessionId === null) {
      return;
    }
    apply({ id: requestId, event: { type: ItemEventType.Delete } });
    try {
      await client.turns.queue.resolve({
        sessionId,
        requestId,
        attemptId,
        resolution,
        acknowledgeDuplicateRisk: resolution === "resent",
      });
      apply({ id: requestId, event: { type: ItemEventType.Deleted } });
    } catch (error) {
      refused(requestId, error);
    }
    await refresh();
  };

  const dismiss = (requestId: string, attemptId: string): Promise<void> => resolveDelivery(requestId, attemptId, "dismissed");
  const resend = (requestId: string, attemptId: string): Promise<void> => resolveDelivery(requestId, attemptId, "resent");

  const beginEdit = async (requestId: string): Promise<EditStarted | null> => {
    if (sessionId === null) {
      return null;
    }
    setBeginning(requestId);
    try {
      const out = await client.turns.queue.edit.begin({ sessionId, requestId });
      await refreshAfter();
      return { requestId, leaseId: out.leaseId, text: textOfEntry(out.request) };
    } catch (error) {
      notifyError(error);
      await refreshAfter();
      return null;
    } finally {
      setBeginning(null);
    }
  };

  const renew = async (requestId: string, leaseId: string): Promise<void> => {
    if (sessionId !== null) {
      await client.turns.queue.edit.begin({ sessionId, requestId, leaseId });
    }
  };

  const commit = async (requestId: string, leaseId: string, text: string, options?: { readonly steer?: boolean }): Promise<void> => {
    if (sessionId !== null) {
      try {
        const out = await client.turns.queue.edit.commit({ sessionId, requestId, leaseId, message: text });
        if (options?.steer && out.turn === null && out.request.state === "queued") {
          apply({ id: requestId, event: { type: ItemEventType.Steer } });
          try {
            await client.turns.queue.promote({ sessionId, requestId });
            apply({ id: requestId, event: { type: ItemEventType.Promoted } });
          } catch (error) {
            if (reasonOf(error) === FailReason.Gone || reasonOf(error) === FailReason.NothingToSteer) {
              apply({ id: requestId, event: { type: ItemEventType.Promoted } });
            } else {
              refused(requestId, error);
            }
          }
        }
      } finally {
        await refreshAfter();
      }
    }
  };

  const cancel = async (requestId: string, leaseId: string): Promise<void> => {
    if (sessionId !== null) {
      try {
        await client.turns.queue.edit.cancel({ sessionId, requestId, leaseId });
      } finally {
        await refreshAfter();
      }
    }
  };

  const place = async (requestId: string, before: string | null): Promise<void> => {
    if (sessionId === null) {
      return;
    }
    try {
      await client.turns.queue.move({ sessionId, requestId, beforeRequestId: before });
      await refreshAfter();
      dispatchSort({ type: SortEventType.Saved });
    } catch (error) {
      const failure = moveFailure(error);
      if (failure.broken) {
        notifyError(error);
      } else {
        notifyInfo(failure.text);
      }
      await refreshAfter();
      dispatchSort({ type: SortEventType.Refused });
    }
  };

  const dragStart = (requestId: string): void => {
    if (sortable && sort.kind === SortKind.Idle) {
      dispatchSort({ type: SortEventType.DragStart, requestId });
    }
  };
  const dragOver = (before: string | null): void => dispatchSort({ type: SortEventType.DragOver, before });
  const dragEnd = (): void => dispatchSort({ type: SortEventType.DragEnd });
  const drop = async (before: string | null): Promise<void> => {
    if (sort.kind !== SortKind.Dragging) {
      return;
    }
    const requestId = sort.requestId;
    dispatchSort({ type: SortEventType.Drop, before, ids });
    if (reorder(ids, requestId, before) !== null) {
      await place(requestId, before);
    }
  };
  const move = async (requestId: string, before: string | null): Promise<void> => {
    if (!sortable || sort.kind !== SortKind.Idle || reorder(ids, requestId, before) === null) {
      return;
    }
    dispatchSort({ type: SortEventType.DragStart, requestId });
    dispatchSort({ type: SortEventType.Drop, before, ids });
    await place(requestId, before);
  };

  return { steering, queued, updates, depth: person.length, total: waiting.length, mode, sort, sortable, dragStart, dragOver, dragEnd, drop, move, steer, remove, beginEdit, renew, commit, cancel, dismiss, resend };
}

const rank = (order: readonly string[], id: string): number => {
  const at = order.indexOf(id);
  return at < 0 ? order.length : at;
};
