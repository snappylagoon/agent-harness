import { FollowEventType, FollowKind, reduceFollow } from "./ScrollFollow";
import type { FollowEvent, FollowState } from "./ScrollFollow";

// What the acceptance of a send asks of the transcript's follow machine (docs/APP.md, "Transcript scrolling"). The screen owns the send; the scroller owns the
// follow state. A send accepted with a new turn asks for the reveal of that message (its user message, just drawn): the machine's own table says what that
// means in the state it is in. Reading history (Escaped), a reveal already waiting (RevealRequired) and a jump in flight (ScrollingToEnd, which the reveal
// replaces) take it; Following keeps following; a state a person or a cancelled reveal left (any other Escaped) is not pulled back. A turn already in the
// thread (a read that already holds it) and a send that was queued or refused (no stored turn) ask for nothing. Only the send of THIS chat asks: a turn
// that starts by itself (a queued message, a delegated result) never comes through here.

/** The follow event for an accepted send: null when nothing new is stored, else `RevealRequired` when the machine takes a reveal now and `Revealed` otherwise (a no-op outside RevealRequired). */
export function sendScrollOf(state: FollowState, storedBefore: number, storedAfter: number): FollowEvent | null {
  if (storedAfter <= storedBefore) return null;
  const request: FollowEvent = { type: FollowEventType.RevealRequired };
  const next = reduceFollow(state, request);
  if (next.kind === FollowKind.RevealRequired) return request;
  return { type: FollowEventType.Revealed };
}
