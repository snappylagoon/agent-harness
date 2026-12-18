import { assertNever } from "@agent-harness/client-sdk";
import type { MethodResult } from "@agent-harness/client-sdk";

import { emptyLiveTurn } from "../../feed/Reducer";
import { viewOfLive } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";

// Regenerate and edit-and-regenerate, drawn at once (optimistic). The person presses; in the SAME frame the thread shows the branch as it will be:
// the turns before the target, then a pending card for the new turn. The server makes its copy meanwhile (`sessions.regenerate` and
// `sessions.edit_and_regenerate` accept the branch id the client chose, so the optimistic timeline IS the real one: the thread key does not change on confirm).
//
// One lifecycle, one reducer. A press is a command (`Requested`); what came back is a fact (`Accepted`, `Rejected`, `Navigated`).
//
//   state \ event   Requested            Accepted(n)           Rejected(n)            Navigated            Dismissed
//   Idle            Optimistic(n)        -                     -                      -                    -
//   Optimistic(m)   -  (one at a time)   n = m: Confirmed      n = m: Failed          Abandoned(m)         -
//   Confirmed       Optimistic(n)        -  (stale)            -                      Idle                 -
//   Failed          Optimistic(n)        -                     -                      Idle                 Idle
//   Abandoned(m)    Optimistic(n)        -  (the branch is made, the person is elsewhere)  -  Idle         Idle
//
// An event whose nonce is not the current one is dropped (a late reply of a request that was replaced or abandoned). "-" is no change.

export const RegenKind = { Idle: "idle", Optimistic: "optimistic", Confirmed: "confirmed", Failed: "failed", Abandoned: "abandoned" } as const;
export type RegenKind = (typeof RegenKind)[keyof typeof RegenKind];

export const RegenEventKind = { Requested: "requested", Accepted: "accepted", Rejected: "rejected", Navigated: "navigated", Dismissed: "dismissed" } as const;
export type RegenEventKind = (typeof RegenEventKind)[keyof typeof RegenEventKind];

/** What the client chose before it asked: ids the server will use, so the optimistic branch needs no swap of timeline. */
export type RegenRequest = {
  readonly nonce: number;
  readonly targetTurnId: string;
  /** The edited text; null for a regenerate (the target's own user text is answered again). */
  readonly text: string | null;
  /** The timeline the person was on (null: the session's active one): where a failure goes back to. */
  readonly baseTimelineId: string | null;
  /** The id of the new branch, chosen by the client. */
  readonly timelineId: string;
  /** The client's id for the new turn: sending it again returns the first branch. */
  readonly externalRef: string;
};

export type RegenState =
  | { readonly kind: typeof RegenKind.Idle }
  | ({ readonly kind: typeof RegenKind.Optimistic } & RegenRequest)
  /** The server named the turn. The request is kept: until the thread or the live view holds the real turn, the pending card still stands in its place. */
  | ({ readonly kind: typeof RegenKind.Confirmed; readonly turnId: string } & RegenRequest)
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
      // one at a time: a second press while the first is in flight is the same click twice
      return state.kind === RegenKind.Optimistic ? state : { kind: RegenKind.Optimistic, ...event.request };
    case RegenEventKind.Accepted:
      return state.kind === RegenKind.Optimistic && state.nonce === event.nonce
        ? { ...state, kind: RegenKind.Confirmed, timelineId: event.timelineId, turnId: event.turnId }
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

/** Whether the screen shows the branch before the server has answered. Everything the screen needs is derived from the state, never kept as a flag. */
export const isOptimistic = (state: RegenState): state is Extract<RegenState, { kind: typeof RegenKind.Optimistic }> => state.kind === RegenKind.Optimistic;

/** The request whose branch is drawn ahead of the server: while it is in flight, and after it was confirmed until the real turn is on screen. */
export const requestShown = (state: RegenState): RegenRequest | null => (state.kind === RegenKind.Optimistic || state.kind === RegenKind.Confirmed ? state : null);

/** The id the pending card has until the server names the turn. */
export const pendingTurnId = (nonce: number): string => `pending:${nonce}`;

/** The React key of the card in the branch's last place: the same before and after the server names the turn, so the card is not mounted twice. */
export function slotKeyOf(state: RegenState, turnId: string): string {
  if (state.kind === RegenKind.Optimistic) {
    return turnId === pendingTurnId(state.nonce) ? `branch:${state.nonce}` : turnId;
  }
  return state.kind === RegenKind.Confirmed && (turnId === state.turnId || turnId === pendingTurnId(state.nonce)) ? `branch:${state.nonce}` : turnId;
}

type Transcript = MethodResult<"sessions.transcript">;
type StoredTurn = Transcript["items"][number];

/** The thread of the new branch before the server has it: the stored turns before the target (the same item objects, so their cards do not render again). */
export function branchPrefix(items: readonly StoredTurn[], targetTurnId: string): readonly StoredTurn[] | null {
  const at = items.findIndex((item) => item.turn.id === targetTurnId);
  return at < 0 ? null : items.slice(0, at);
}

/** The cache entry of the new branch's thread: the thread it comes from, cut before the target, with the branch's own timeline record. */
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

/** The pending card: the user's text (the edited one for an edit) and the running spinner row. `target` is the view of the turn answered again. */
export function pendingView(request: RegenRequest, target: TurnView | null): TurnView {
  const id = pendingTurnId(request.nonce);
  const text = request.text ?? target?.userText ?? "";
  const live = viewOfLive(emptyLiveTurn(text, id), id);
  // a regenerate keeps what the first message had (its files); the loop names the copy afresh
  return request.text === null && target !== null ? { ...live, userMessages: target.userMessages.map((message) => ({ ...message, messageId: null })) } : live;
}
