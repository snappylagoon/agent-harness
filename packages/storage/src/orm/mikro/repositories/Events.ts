/** `MikroSessionEventRepository`: `ISessionEventRepository` over MikroORM (all three methods). */

import type { ISessionEventRepository } from "@agent-harness/sessions/repositories/Events";
import { SessionAppliedEventEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

export class MikroSessionEventRepository implements ISessionEventRepository {
  constructor(private readonly unit: MikroUnit) {}

  async applied(turnId: string, seq: number): Promise<boolean> {
    return (await this.unit.count(SessionAppliedEventEntity, { turnId, seq })) > 0;
  }

  async mark(turnId: string, seq: number, kind: string): Promise<void> {
    await this.unit.insert(SessionAppliedEventEntity, { turnId, seq, kind, appliedAt: this.unit.now() });
  }

  async last(turnId: string): Promise<number> {
    const found = await this.unit.rows<{ readonly seq: number }>(SessionAppliedEventEntity, { turnId }, { orderBy: { seq: "desc" }, limit: 1 });
    return found[0]?.seq ?? 0;
  }
}
