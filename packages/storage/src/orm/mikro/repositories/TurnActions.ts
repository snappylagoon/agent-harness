/** `MikroTurnActionRepository`: `ITurnActionRepository` over MikroORM. Append-only. */

import type { ITurnActionRepository, SessionTurnAction, TurnActionKind } from "@agent-harness/sessions";
import { SessionTurnActionEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

export class MikroTurnActionRepository implements ITurnActionRepository {
  constructor(private readonly unit: MikroUnit) {}

  async append(action: SessionTurnAction): Promise<void> {
    action.at ??= this.unit.now();
    await this.unit.insert(SessionTurnActionEntity, action);
  }

  async latest(turnId: string, kind: TurnActionKind): Promise<SessionTurnAction | null> {
    const [row] = await this.unit.rows<SessionTurnAction>(SessionTurnActionEntity, { turnId, kind }, { orderBy: { at: "desc", id: "desc" }, limit: 1 });
    return row ?? null;
  }
}
