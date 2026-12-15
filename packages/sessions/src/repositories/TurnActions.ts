import type { SessionTurnAction, TurnActionKind } from "../records";

/** `ITurnActionRepository`: the actions on turns and who did them (`records/TurnAction.ts`). Append-only: no update, no delete. */
export interface ITurnActionRepository {
  /** Add a row; `at` is set to the unit's time when null. */
  append(action: SessionTurnAction): Promise<void>;

  /** The newest action of this kind on the turn, or null. */
  latest(turnId: string, kind: TurnActionKind): Promise<SessionTurnAction | null>;
}
