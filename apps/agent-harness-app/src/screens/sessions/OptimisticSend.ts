import type { QueryClient } from "@tanstack/react-query";
import type { MethodResult } from "@agent-harness/client-sdk";

import { keys } from "../../client/Query";
import { PendingEventKind, PendingSessionKind, dispatchPending } from "../../features/chat/PendingSession";
import { SendKind, SendStep } from "../../features/chat/SendSteps";
import type { SendState, SendStore } from "../../features/chat/SendSteps";
import { IDLE_SEND } from "../../features/chat/SendSteps";

// The optimistic first message: the caches say the session exists (so the navigation owner opens its tab with no lookup), the pending machine
// (`PendingSession.ts`) draws the message, and `run` (the three calls of `runSend`) works in the background. A failure keeps the machine in `failed`;
// `retryPending` runs the same store again, which resumes at the step that failed.

type Session = MethodResult<"sessions.get">["session"];
type Listed = readonly { readonly id: string }[];

export function optimisticSession(sessionId: string, labels: Readonly<Record<string, string>>): Session {
  const stamp = new Date().toISOString();
  return { id: sessionId, agentRef: "default", sessionType: "chat", ownerId: "", tenant: "", activeTimelineId: null, title: null, titleRunId: null, state: "active", forkedFromSessionId: null, forkedFromTurnId: null, trigger: "manual", source: null, parentSessionId: null, parentTurnId: null, parentCallId: null, idempotencyKey: null, labels, teamRef: null, createdAt: stamp, updatedAt: stamp } as unknown as Session;
}

/** Put the session in the caches the route and the sidebar read: its detail, its root (itself, in `projectId`), and the head of the list of its scope. No request. */
export function seedSession(queries: QueryClient, session: Session, projectId: string | null): void {
  queries.setQueryData(keys.sessions.get(session.id), { session, head: null, turnCount: 0 });
  queries.setQueryData(keys.sessions.root(session.id), { rootId: session.id, projectId });
  queries.setQueryData<Listed>(keys.sessions.list({ project: projectId ?? "" }), (rows) => rows === undefined ? rows : [session, ...rows.filter((row) => row.id !== session.id)]);
}

type Attempt = () => Promise<void>;
const attempts = new Map<string, Attempt>();

export type OptimisticInput = {
  readonly sessionId: string;
  /** The client's id of the first turn (`external_ref` of `turns.start`). */
  readonly externalRef: string;
  readonly text: string;
  readonly fileNames: readonly string[];
  /** The store the attempts share; `runSend` reads and writes it. */
  readonly store: SendStore;
  /** One attempt of create, attach and start (`runSend`); the session id when the turn started, null when a call is already in flight. */
  readonly run: () => Promise<string | null>;
  /** After the turn started (the stored chat takes over). */
  readonly onStarted?: () => void;
  readonly onFailed?: (error: unknown) => void;
};

const stepOf = (state: SendState): SendStep | null => {
  switch (state.kind) {
    case SendKind.Creating: return SendStep.Create;
    case SendKind.Attaching: return SendStep.Attach;
    case SendKind.Starting: return SendStep.Start;
    case SendKind.Idle:
    case SendKind.Failed:
    case SendKind.Uncertain: return null;
    default: return null;
  }
};

/** Show the message at once and run the send in the background. Does not wait. */
export function startOptimistic(input: OptimisticInput): void {
  const { sessionId, store } = input;
  store.current = IDLE_SEND;
  const watch = store.changed;
  const attempt: Attempt = async () => {
    try {
      const done = await input.run();
      if (done !== null) { dispatchPending({ kind: PendingEventKind.Started, sessionId }); input.onStarted?.(); }
    } catch (error) {
      dispatchPending({ kind: PendingEventKind.Failed, sessionId, error });
      input.onFailed?.(error);
    }
  };
  (store as { changed?: () => void }).changed = () => {
    watch?.();
    const step = stepOf(store.current);
    if (step !== null) dispatchPending({ kind: PendingEventKind.Progress, sessionId, step });
  };
  attempts.set(sessionId, attempt);
  dispatchPending({ kind: PendingEventKind.Submit, sessionId, text: input.text, fileNames: input.fileNames, externalRef: input.externalRef });
  void attempt();
}

export function retryPending(sessionId: string): void {
  const next = dispatchPending({ kind: PendingEventKind.Retry, sessionId });
  if (next.kind === PendingSessionKind.Creating) void attempts.get(sessionId)?.();
}

export function discardPending(sessionId: string): void {
  dispatchPending({ kind: PendingEventKind.Discard, sessionId });
  attempts.delete(sessionId);
}
