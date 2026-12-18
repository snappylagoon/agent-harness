import { emptyLiveTurn } from "../../feed/Reducer";
import { viewOfLive } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";

// The first turn of a new session, drawn before the thread read holds it. The client chooses the id of the turn (`external_ref` of `turns.start`, kept on the
// stored turn and returned by `sessions.transcript`), so the card drawn from the person's text and the stored card are ONE card: they share the React key
// `firstSlotKey`, and the stored chat never shows a skeleton or an empty page in the window between "the host has the turn" and "the thread was read".
// The state that says when to draw it is `PendingSession.ts` (`settling`); this file is the pure part.

/** The turn id of the drawn card: never sent to the host (a stop or a follow of it is ignored). */
export const firstTurnId = (externalRef: string): string => `first:${externalRef}`;

export const isFirstTurnId = (turnId: string): boolean => turnId.startsWith("first:");

/** The React key of the first card: the same before and after the stored turn replaces it, so its DOM nodes stay. */
export const firstSlotKey = (externalRef: string): string => `first-slot:${externalRef}`;

type Held = { readonly turn: { readonly id: string; readonly externalRef: string | null } };

/** The stored turn the client's id names, when a read holds it. */
export const storedFirst = (items: readonly Held[] | undefined, externalRef: string): Held["turn"] | null => items?.find((item) => item.turn.externalRef === externalRef)?.turn ?? null;

/** The card: the person's message and the running row, the same as a turn the engine just started. */
export function firstTurnView(externalRef: string, text: string): TurnView {
  const id = firstTurnId(externalRef);
  return viewOfLive(emptyLiveTurn(text, id), id);
}

/** The key a card takes in the thread: the first turn's drawn card and its stored turn share one; any other keeps its turn id. */
export const slotOf = (turnId: string, firstRef: string | null, storedFirstId: string | null): string | null =>
  firstRef !== null && (turnId === firstTurnId(firstRef) || turnId === storedFirstId) ? firstSlotKey(firstRef) : null;

/**
 * Whether the card has the person's message. A turn the host just started has none: its message is on the turn's request and is written as a message row only
 * when the run begins (`SessionJournal`), so a read of the thread in that window returns the turn with no user message (`tests/sessions/FirstSend.test.ts`).
 */
export const hasUserMessage = (view: TurnView): boolean => view.userMessages.length > 0;

/** The stored first turn, with the person's text put in while the host has not written its message row. Any other view is returned as it is. */
export const withFirstText = (view: TurnView, text: string): TurnView =>
  hasUserMessage(view) ? view : { ...view, userText: text, userMessages: [{ messageId: null, text, attachments: [], skills: [] }] };
