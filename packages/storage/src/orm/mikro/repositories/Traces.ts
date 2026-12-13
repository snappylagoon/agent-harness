/** `MikroSessionTraceRepository`: `ISessionTraceRepository` over MikroORM (all four methods). */

import type { SessionTurnTrace } from "@agent-harness/sessions";
import type { ISessionTraceRepository } from "@agent-harness/sessions/repositories/Traces";
import { SessionTurnTraceEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { without } from "./Support";

export class MikroSessionTraceRepository implements ISessionTraceRepository {
  constructor(private readonly unit: MikroUnit) {}

  async add(span: SessionTurnTrace): Promise<void> {
    await this.unit.insert(SessionTurnTraceEntity, span);
  }

  async get(spanId: string): Promise<SessionTurnTrace | null> {
    return await this.unit.one<SessionTurnTrace>(SessionTurnTraceEntity, { id: spanId });
  }

  async save(span: SessionTurnTrace): Promise<void> {
    await this.unit.update(SessionTurnTraceEntity, { id: span.id }, without(span, "id"));
  }

  async ofTurn(turnId: string): Promise<readonly SessionTurnTrace[]> {
    return await this.unit.rows<SessionTurnTrace>(SessionTurnTraceEntity, { turnId }, { orderBy: { attempt: "asc" } });
  }
}
