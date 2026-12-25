import { assertNever } from "@agent-harness/client-sdk";

import { emptyLiveTurn } from "../../feed/Reducer";
import { LiveTurnPhase } from "../../feed/TurnStatus";
import { viewOfLive } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";


export const OptimisticSendKind = { Idle: "idle", Sending: "sending", Confirmed: "confirmed" } as const;
export type OptimisticSendKind = (typeof OptimisticSendKind)[keyof typeof OptimisticSendKind];

export const OptimisticSendEventKind = { Submit: "submit", Accepted: "accepted", Settled: "settled", Failed: "failed" } as const;
export type OptimisticSendEventKind = (typeof OptimisticSendEventKind)[keyof typeof OptimisticSendEventKind];

export type OptimisticSendState =
  | { readonly kind: typeof OptimisticSendKind.Idle }
  | { readonly kind: typeof OptimisticSendKind.Sending; readonly nonce: number; readonly sessionId: string; readonly timelineId: string | null; readonly text: string; readonly startedAt: number }
  | { readonly kind: typeof OptimisticSendKind.Confirmed; readonly nonce: number; readonly sessionId: string; readonly timelineId: string | null; readonly turnId: string; readonly text: string };

export type OptimisticSendEvent =
  | { readonly type: typeof OptimisticSendEventKind.Submit; readonly nonce: number; readonly sessionId: string; readonly timelineId: string | null; readonly text: string; readonly startedAt: number }
  | { readonly type: typeof OptimisticSendEventKind.Accepted; readonly nonce: number; readonly turnId: string; readonly timelineId: string | null }
  | { readonly type: typeof OptimisticSendEventKind.Settled; readonly nonce: number }
  | { readonly type: typeof OptimisticSendEventKind.Failed; readonly nonce: number };

export const optimisticSendIdle: OptimisticSendState = { kind: OptimisticSendKind.Idle };

export function reduceOptimisticSend(state: OptimisticSendState, event: OptimisticSendEvent): OptimisticSendState {
  switch (event.type) {
    case OptimisticSendEventKind.Submit:
      return {
        kind: OptimisticSendKind.Sending,
        nonce: event.nonce,
        sessionId: event.sessionId,
        timelineId: event.timelineId,
        text: event.text,
        startedAt: event.startedAt,
      };
    case OptimisticSendEventKind.Accepted:
      return state.kind === OptimisticSendKind.Sending && state.nonce === event.nonce
        ? {
            kind: OptimisticSendKind.Confirmed,
            nonce: state.nonce,
            sessionId: state.sessionId,
            timelineId: event.timelineId ?? state.timelineId,
            turnId: event.turnId,
            text: state.text,
          }
        : state;
    case OptimisticSendEventKind.Settled:
    case OptimisticSendEventKind.Failed:
      return state.kind !== OptimisticSendKind.Idle && state.nonce === event.nonce ? optimisticSendIdle : state;
    default:
      return assertNever(event, "optimistic send event");
  }
}

export const optimisticTurnId = (nonce: number): string => `optimistic:${nonce}`;

export const isOptimisticTurnId = (turnId: string): boolean => turnId.startsWith("optimistic:");

export const optimisticSlotKey = (nonce: number): string => `send-slot:${nonce}`;

export function optimisticSlotOf(state: OptimisticSendState, turnId: string): string | null {
  if (state.kind === OptimisticSendKind.Sending && turnId === optimisticTurnId(state.nonce)) {
    return optimisticSlotKey(state.nonce);
  }
  if (state.kind === OptimisticSendKind.Confirmed && (turnId === state.turnId || turnId === optimisticTurnId(state.nonce))) {
    return optimisticSlotKey(state.nonce);
  }
  return null;
}

export function optimisticSendView(state: Extract<OptimisticSendState, { readonly kind: typeof OptimisticSendKind.Sending }>): TurnView {
  const id = optimisticTurnId(state.nonce);
  return {
    ...viewOfLive(emptyLiveTurn(state.text, id, LiveTurnPhase.PreparingRequest), id),
    startedAt: state.startedAt,
  };
}
