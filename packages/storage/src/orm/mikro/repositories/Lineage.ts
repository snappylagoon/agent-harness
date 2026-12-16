/** `MikroLineageRepository`: `ILineageRepository` over MikroORM. Insert only. */

import type { LineageKind } from "@agent-harness/core";
import type { ILineageRepository, LineageRecord } from "@agent-harness/sessions";
import { LineageEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

export class MikroLineageRepository implements ILineageRepository {
  constructor(private readonly unit: MikroUnit) {}

  async put(row: LineageRecord): Promise<LineageRecord> {
    const stored = { ...row, createdAt: row.createdAt ?? this.unit.now() };
    await this.unit.insert(LineageEntity, stored);
    return stored;
  }

  async listByProject(tenant: string, projectId: string): Promise<readonly LineageRecord[]> {
    return await this.unit.rows<LineageRecord>(LineageEntity, { tenant, projectId }, { orderBy: { createdAt: "asc", id: "asc" } });
  }

  async listByChild(tenant: string, kind: LineageKind, id: string): Promise<readonly LineageRecord[]> {
    return await this.unit.rows<LineageRecord>(LineageEntity, { tenant, childKind: kind, childId: id }, { orderBy: { createdAt: "asc", id: "asc" } });
  }

  async listByParent(tenant: string, kind: LineageKind, id: string): Promise<readonly LineageRecord[]> {
    return await this.unit.rows<LineageRecord>(LineageEntity, { tenant, parentKind: kind, parentId: id }, { orderBy: { createdAt: "asc", id: "asc" } });
  }
}
