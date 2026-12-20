import type { SessionTurnAction, TurnActionKind } from "../records";

export interface ITurnActionRepository {
  append(action: SessionTurnAction): Promise<void>;

  latest(turnId: string, kind: TurnActionKind): Promise<SessionTurnAction | null>;
}
