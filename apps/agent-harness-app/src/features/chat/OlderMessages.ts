import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

import { assertNever } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { readOlderMessages } from "./Transcript";
import type { Transcript } from "./Transcript";

// Reading older messages of one turn. One read per turn at a time, shared by every view of the turn.
//
//   idle | failed --requested--> loading
//   loading       --loaded-->    idle
//   loading       --failed-->    failed   (only the button asks again)
//   any other event changes nothing

export const PagerKind = { Idle: "idle", Loading: "loading", Failed: "failed" } as const;
export type PagerKind = (typeof PagerKind)[keyof typeof PagerKind];
export const PagerEvent = { Requested: "requested", Loaded: "loaded", Failed: "failed" } as const;
export type PagerEvent = (typeof PagerEvent)[keyof typeof PagerEvent];

export function reducePager(state: PagerKind, event: PagerEvent): PagerKind {
  switch (event) {
    case PagerEvent.Requested:
      return PagerKind.Loading;
    case PagerEvent.Loaded:
      return state === PagerKind.Loading ? PagerKind.Idle : state;
    case PagerEvent.Failed:
      return state === PagerKind.Loading ? PagerKind.Failed : state;
    default:
      return assertNever(event, "pager event");
  }
}

const states = new Map<string, PagerKind>();
const watchers = new Set<() => void>();
const stateOf = (turnId: string): PagerKind => states.get(turnId) ?? PagerKind.Idle;
const send = (turnId: string, event: PagerEvent): void => {
  states.set(turnId, reducePager(stateOf(turnId), event));
  for (const notify of [...watchers]) notify();
};
const watch = (notify: () => void): (() => void) => {
  watchers.add(notify);
  return () => void watchers.delete(notify);
};

/** `load` reads the page below `before` into every cached thread of the session. */
export function useOlderMessages(sessionId: string, turnId: string, before: number): { readonly state: PagerKind; readonly load: () => void } {
  const client = useClient();
  const queries = useQueryClient();
  const state = useSyncExternalStore(watch, () => stateOf(turnId), () => PagerKind.Idle);
  const load = useCallback((): void => {
    if (stateOf(turnId) === PagerKind.Loading) return;
    // The cache is ahead of the render: a cursor already read is not asked for again.
    const threads = queries.getQueriesData<Transcript>({ queryKey: ["sessions", "thread", sessionId] });
    if (!threads.some(([, thread]) => thread?.items.some((item) => item.turn.id === turnId && item.olderBeforeSequence === before))) return;
    send(turnId, PagerEvent.Requested);
    readOlderMessages(client, sessionId, turnId, before).then(
      (apply) => {
        queries.setQueriesData<Transcript>({ queryKey: ["sessions", "thread", sessionId] }, (current) => (current === undefined ? current : apply(current)));
        send(turnId, PagerEvent.Loaded);
      },
      () => send(turnId, PagerEvent.Failed),
    );
  }, [client, queries, sessionId, turnId, before]);
  return { state, load };
}
