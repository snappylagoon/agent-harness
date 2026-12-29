import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";

export type TurnOwner = { readonly sessionId: string; readonly turnId: string };

/**
 * The turn that pays for work on content it owns. null: tenant level (no such turn, another tenant's, or a copy a
 * branch made, whose total is the copied one and has no rows of its own).
 */
export async function turnOwnerOf(uow: ISessionUnitOfWork, tenant: string, turnId: string | null | undefined): Promise<TurnOwner | null> {
  if (!turnId) return null;
  const turn = await uow.turns.get(turnId);
  if (turn === null || turn.originTurnId !== null) return null;
  // The session holds the tenant: not every stored turn row repeats it.
  const session = await uow.sessions.get(turn.sessionId);
  return session === null || session.tenant !== tenant ? null : { sessionId: turn.sessionId, turnId: turn.id };
}
