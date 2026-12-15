/** `MikroToolGroupRepository`: `IToolGroupRepository` over MikroORM. A write or a removal appends `tool_groups.changed` in the same unit. */

import { EventType } from "@agent-harness/event-bus";
import type { IToolGroupRepository, ToolGroupRecord } from "@agent-harness/sessions";
import { ToolGroupEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";
import { without } from "./Support";

export class MikroToolGroupRepository implements IToolGroupRepository {
  constructor(private readonly unit: MikroUnit) {}

  async list(): Promise<readonly ToolGroupRecord[]> {
    return await this.unit.rows<ToolGroupRecord>(ToolGroupEntity, {}, { orderBy: { name: "asc" } });
  }

  async get(id: string): Promise<ToolGroupRecord | null> {
    return await this.unit.one<ToolGroupRecord>(ToolGroupEntity, { id });
  }

  async getByName(name: string): Promise<ToolGroupRecord | null> {
    return await this.unit.one<ToolGroupRecord>(ToolGroupEntity, { name });
  }

  async put(group: ToolGroupRecord): Promise<ToolGroupRecord> {
    const now = this.unit.now();
    const stored = await this.get(group.id);
    let row: ToolGroupRecord;
    if (stored === null) {
      row = { ...group, createdAt: group.createdAt ?? now, updatedAt: now };
      await this.unit.insert(ToolGroupEntity, row);
    } else {
      row = { ...group, createdAt: stored.createdAt, updatedAt: now };
      await this.unit.update(ToolGroupEntity, { id: group.id }, without(row, "id"));
    }
    await emitEvent(this.unit, EventType.ToolGroupsChanged, group.id, { group_id: group.id });
    return row;
  }

  async delete(id: string): Promise<boolean> {
    const removed = (await this.unit.delete(ToolGroupEntity, { id })) > 0;
    if (removed) {
      await emitEvent(this.unit, EventType.ToolGroupsChanged, id, { group_id: id });
    }
    return removed;
  }
}
