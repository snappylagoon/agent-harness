import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";

/**
 * The unit a running turn holds, by conversation id (the session id without dashes, as a tool call carries it).
 *
 * Why: a store with one connection leases it to one unit at a time, and a turn's unit holds it while the turn runs. A tool of the
 * turn that opened a unit of its own (the memory tools) would wait for a lease its own caller keeps: a deadlock. It asks here for
 * the turn's unit and reads through it instead. Nothing is held outside a turn: `hold` returns the release.
 */
const held = new Map<string, ISessionUnitOfWork>();

const keyOf = (sessionId: string): string => sessionId.replaceAll("-", "");

/** Mark `uow` as the unit of the turn running in `sessionId`; call the result when the turn ends. */
export function holdTurnUnit(sessionId: string, uow: ISessionUnitOfWork): () => void {
  const key = keyOf(sessionId);
  held.set(key, uow);
  return () => {
    if (held.get(key) === uow) {
      held.delete(key);
    }
  };
}

/** The unit of the turn running in the conversation `conversationId`, or `undefined` when no turn of this process holds one. */
export function turnUnitOf(conversationId: string | null | undefined): ISessionUnitOfWork | undefined {
  return conversationId === null || conversationId === undefined ? undefined : held.get(conversationId);
}
