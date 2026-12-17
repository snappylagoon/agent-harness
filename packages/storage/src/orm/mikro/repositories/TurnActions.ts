/** `MikroTurnActionRepository`: `ITurnActionRepository` over MikroORM. Append-only. */

import { EventType } from "@agent-harness/event-bus";
import { type ITurnActionRepository, type SessionTurnAction, TurnActionKind } from "@agent-harness/sessions";
import { SessionTurnActionEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";

export class MikroTurnActionRepository implements ITurnActionRepository {
  constructor(private readonly unit: MikroUnit) {}

  async append(action: SessionTurnAction): Promise<void> {
    action.at ??= this.unit.now();
    await this.unit.insert(SessionTurnActionEntity, action);
    if (action.kind === TurnActionKind.Steer) {
      // a steer is an action and an event in one unit: turn.steered carries ids and who steered
      await emitEvent(this.unit, EventType.TurnSteered, action.sessionId, {
        session_id: action.sessionId,
        turn_id: action.turnId,
        request_id: action.requestId,
        actor_id: action.actorId,
        actor_kind: action.actorKind,
      });
    }
  }

  async latest(turnId: string, kind: TurnActionKind): Promise<SessionTurnAction | null> {
    const [row] = await this.unit.rows<SessionTurnAction>(SessionTurnActionEntity, { turnId, kind }, { orderBy: { at: "desc", id: "desc" }, limit: 1 });
    return row ?? null;
  }
}
