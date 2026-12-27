import { assertNever } from "@agent-harness/client-sdk";
import type { MethodResult } from "@agent-harness/client-sdk";

import { emptyLiveTurn } from "../../feed/Reducer";
import { viewOfLive } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";


export const RegenKind = { Idle: "idle", Optimistic: "optimistic", Confirmed: "confirmed", Failed: "failed", Abandoned: "abandoned" } as const;
export type RegenKind = (typeof RegenKind)[keyof typeof RegenKind];

export const RegenEventKind = { Requested: "requested", Accepted: "accepted", Rejected: "rejected", Navigated: "navigated", Dismissed: "dismissed" } as const;
export type RegenEventKind = (typeof RegenEventKind)[keyof typeof RegenEventKind];

export type RegenRequest = {
  readonly nonce: number;
  readonly targetTurnId: string;
  readonly text: string | null;
  readonly baseTimelineId: string | null;
  readonly timelineId: string;
  readonly externalRef: string;
};

export type RegenState =
  | { readonly kind: typeof RegenKind.Idle }
  | ({ readonly kind: typeof RegenKind.Optimistic } & RegenRequest)
  | { readonly kind: typeof RegenKind.Confirmed; readonly nonce: number; readonly turnId: string }
  | { readonly kind: typeof RegenKind.Failed; readonly nonce: number; readonly text: string | null; readonly error: unknown }
  | { readonly kind: typeof RegenKind.Abandoned; readonly nonce: number };

export type RegenEvent =
  | { readonly type: typeof RegenEventKind.Requested; readonly request: RegenRequest }
  | { readonly type: typeof RegenEventKind.Accepted; readonly nonce: number; readonly turnId: string; readonly timelineId: string }
  | { readonly type: typeof RegenEventKind.Rejected; readonly nonce: number; readonly error: unknown }
  | { readonly type: typeof RegenEventKind.Navigated }
  | { readonly type: typeof RegenEventKind.Dismissed };

export const regenIdle: RegenState = { kind: RegenKind.Idle };

export function reduceRegen(state: RegenState, event: RegenEvent): RegenState {
  switch (event.type) {
    case RegenEventKind.Requested:
      return state.kind === RegenKind.Optimistic ? state : { kind: RegenKind.Optimistic, ...event.request };
    case RegenEventKind.Accepted:
      return state.kind === RegenKind.Optimistic && state.nonce === event.nonce
        ? { kind: RegenKind.Confirmed, nonce: event.nonce, turnId: event.turnId }
        : state;
    case RegenEventKind.Rejected:
      return state.kind === RegenKind.Optimistic && state.nonce === event.nonce ? { kind: RegenKind.Failed, nonce: state.nonce, text: state.text, error: event.error } : state;
    case RegenEventKind.Navigated:
      switch (state.kind) {
        case RegenKind.Optimistic:
          return { kind: RegenKind.Abandoned, nonce: state.nonce };
        case RegenKind.Confirmed:
        case RegenKind.Failed:
          return regenIdle;
        case RegenKind.Idle:
        case RegenKind.Abandoned:
          return state;
        default:
          return assertNever(state, "regen state");
      }
    case RegenEventKind.Dismissed:
      return state.kind === RegenKind.Failed || state.kind === RegenKind.Abandoned ? regenIdle : state;
    default:
      return assertNever(event, "regen event");
  }
}

export const isOptimistic = (state: RegenState): state is Extract<RegenState, { kind: typeof RegenKind.Optimistic }> => state.kind === RegenKind.Optimistic;

// Acceptance hands the card to the live turn. A later transcript page can omit
// that turn without making the original request pending again.
export const requestShown = (state: RegenState): RegenRequest | null => isOptimistic(state) ? state : null;

export const pendingTurnId = (nonce: number): string => `pending:${nonce}`;

export function slotKeyOf(state: RegenState, turnId: string): string {
  if (state.kind === RegenKind.Optimistic) {
    return turnId === pendingTurnId(state.nonce) ? `branch:${state.nonce}` : turnId;
  }
  return state.kind === RegenKind.Confirmed && turnId === state.turnId ? `branch:${state.nonce}` : turnId;
}

type Transcript = MethodResult<"sessions.transcript">;
type StoredTurn = Transcript["items"][number];

export function branchPrefix(items: readonly StoredTurn[], targetTurnId: string): readonly StoredTurn[] | null {
  const at = items.findIndex((item) => item.turn.id === targetTurnId);
  return at < 0 ? null : items.slice(0, at);
}

export function seededThread(current: Transcript, request: RegenRequest): Transcript | null {
  const prefix = branchPrefix(current.items, request.targetTurnId);
  if (prefix === null) {
    return null;
  }
  const last = prefix[prefix.length - 1];
  return {
    ...current,
    timeline: {
      ...current.timeline,
      id: request.timelineId,
      parentTimelineId: current.timeline.id,
      branchedFromTurnId: last === undefined ? null : last.turn.id,
      branchReason: request.text === null ? "regenerate" : "edit",
    },
    items: [...prefix],
    nextCursor: null,
  };
}

export function pendingView(request: RegenRequest, target: TurnView | null): TurnView {
  const id = pendingTurnId(request.nonce);
  const text = request.text ?? target?.userText ?? "";
  const live = viewOfLive(emptyLiveTurn(text, id), id);
  return request.text === null && target !== null ? { ...live, userMessages: target.userMessages.map((message) => ({ ...message, messageId: null })) } : live;
}
