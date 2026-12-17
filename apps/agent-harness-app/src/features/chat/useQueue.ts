import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useReducer, useState } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";

import { textOf } from "../../feed/Reducer";
import type { Dict } from "../../lib/Json";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";
import { FailReason, ItemEventType, ItemKind, failureText, itemStateIn, panelModeOf, reasonOf, transitions } from "./QueueMachines";
import type { PanelMode, QueueItemEvent, QueueItemUi } from "./QueueMachines";
import { messageOf } from "../../lib/Errors";

// The queue of a session as the composer sees it: the waiting requests (`turns.queue.list`, not polled: the session and turn events on the bus invalidate it, see `useBusInvalidation`), what the person
// has asked of each item and is waiting for, and the calls (steer, delete, edit). The composer owns the edit itself (it has the box); the panel
// mode is derived from its edit, the begin in flight and the lease the server lists (`panelModeOf`).

export type QueueEntry = Awaited<ReturnType<AgentClient["turns"]["queue"]["list"]>>["items"][number];

/** How often a lease is renewed while a message is edited. Tests shorten it. */
export const queueTiming = { renewMs: 30_000 };

/** The text of a request's message as typed: `textOf` of the feed, so a skill body, a command's expansion and a turn note are not shown, nor handed back to the composer by an edit (the host keeps the skill parts on commit and expands a command line again); a prompt command shows as the line typed for it. */
export function textOfEntry(entry: QueueEntry): string {
  return textOf(entry.content as unknown as Dict);
}

/** What the person asked of one item and is waiting for, with the words to show when it failed. */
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
  /** The words under the item when its last action failed. */
  readonly failure: string | null;
};

export type EditStarted = { readonly requestId: string; readonly leaseId: string; readonly text: string };

export type UseQueue = {
  readonly steering: readonly QueueItem[];
  readonly queued: readonly QueueItem[];
  readonly depth: number;
  readonly mode: PanelMode;
  readonly steer: (requestId: string) => Promise<void>;
  readonly remove: (requestId: string) => Promise<void>;
  /** Take the lease and give the message's text; null when it was refused (the reason is on screen). */
  readonly beginEdit: (requestId: string) => Promise<EditStarted | null>;
  readonly renew: (requestId: string, leaseId: string) => Promise<void>;
  readonly commit: (requestId: string, leaseId: string, text: string) => Promise<void>;
  readonly cancel: (requestId: string, leaseId: string) => Promise<void>;
};

export function useQueue(sessionId: string | null, options: { readonly editing: { readonly requestId: string; readonly leaseId: string } | null }): UseQueue {
  const client = useClient();
  const queries = useQueryClient();
  const [local, apply] = useReducer(reduceLocal, {});
  const [beginning, setBeginning] = useState<string | null>(null);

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
  /** A look at the queue after a call, which never throws: a failed look must not replace the error of the call it follows. */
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
  const steering = waiting.filter((item) => item.kind === "steer").map(itemOf);
  const queued = waiting.filter((item) => item.kind === "message").map(itemOf);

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

  const commit = async (requestId: string, leaseId: string, text: string): Promise<void> => {
    if (sessionId !== null) {
      try {
        await client.turns.queue.edit.commit({ sessionId, requestId, leaseId, message: text });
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

  return { steering, queued, depth: waiting.length, mode, steer, remove, beginEdit, renew, commit, cancel };
}
