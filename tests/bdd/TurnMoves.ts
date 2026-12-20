import { SessionTurnState, TurnEventKind, sessionTurnStateSuspended, sessionTurnStateTerminal } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";

export async function moveTurnTo(uow: ISessionUnitOfWork, turnId: string, to: SessionTurnState): Promise<void> {
  const turn = (await uow.turns.get(turnId))!;
  if (turn.state === SessionTurnState.Pending && to !== SessionTurnState.Pending) {
    if (!(await uow.turns.claim(turn.id, "steps", new Date()))) {
      throw new Error(`the turn ${turn.id} could not be claimed`);
    }
  }
  if (to === turn.state) {
    return;
  }
  const event = sessionTurnStateTerminal(to)
    ? ({ kind: TurnEventKind.End, to } as const)
    : sessionTurnStateSuspended(to)
      ? ({ kind: TurnEventKind.Suspend, to } as const)
      : to === SessionTurnState.AwaitingApproval
        ? ({ kind: TurnEventKind.HoldApproval } as const)
        : null;
  if (event === null || !(await uow.turns.move(turn, event))) {
    throw new Error(`the turn ${turn.id} cannot go from ${turn.state} to ${to}`);
  }
}
