import { SessionState, sessionTurnStateTerminal } from "./records";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";

/** Rebuild the list from persisted direct children, including pending and suspended work. */
export async function runningChildren(uow: ISessionUnitOfWork, parentId: string) {
  const children = await uow.sessions.childrenOf(parentId);
  const running = [];
  for (const child of children) {
    if (child.state !== SessionState.Active && child.state !== SessionState.Suspended) continue;
    const turn = await uow.turns.current(child.id);
    if (turn === null || sessionTurnStateTerminal(turn.state)) continue;
    running.push({ session_id: child.id, agent: child.agentRef, turn_id: turn.id, state: turn.state });
  }
  return running;
}
