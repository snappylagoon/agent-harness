/**
 * `MikroSessionFileUnits`: `ISessionFileUnits` over MikroORM. A unit's id is the owner id of its `file_unit` vectors and jobs, so every
 * method that removes units removes those with them (`dropOwners`). Leaf rows: no lock beyond the session's.
 */

import type { ISessionUnitOfWork, SessionFileUnit } from "@agent-harness/sessions";
import { VectorOwnerKind } from "@agent-harness/sessions";
import { SessionFileUnitEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { dropOwners } from "./Embeddings";
import { select } from "./Support";

type ISessionFileUnits = ISessionUnitOfWork["sessionFileUnits"];

export class MikroSessionFileUnits implements ISessionFileUnits {
  constructor(private readonly unit: MikroUnit) {}

  async replaceForFile(fileId: string, units: readonly SessionFileUnit[]): Promise<void> {
    await this.deleteForFile(fileId);
    const now = this.unit.now();
    for (const one of units) {
      await this.unit.insert(SessionFileUnitEntity, { ...one, createdAt: one.createdAt ?? now });
    }
  }

  async listByFile(fileId: string, range: { readonly from?: number; readonly to?: number } = {}): Promise<SessionFileUnit[]> {
    const index: Record<string, number> = {};
    if (range.from !== undefined) {
      index["$gte"] = range.from;
    }
    if (range.to !== undefined) {
      index["$lte"] = range.to;
    }
    const where = Object.keys(index).length === 0 ? { fileId } : { fileId, unitIndex: index };
    return await this.unit.rows<SessionFileUnit>(SessionFileUnitEntity, where, { orderBy: { unitIndex: "asc" } });
  }

  async get(id: string): Promise<SessionFileUnit | null> {
    return await this.unit.one<SessionFileUnit>(SessionFileUnitEntity, { id });
  }

  async countByFile(fileId: string): Promise<number> {
    return await this.unit.count(SessionFileUnitEntity, { fileId });
  }

  async deleteForFile(fileId: string): Promise<number> {
    return await this.drop("file_id", fileId);
  }

  async deleteForSession(sessionId: string): Promise<number> {
    return await this.drop("session_id", sessionId);
  }

  private async drop(column: "file_id" | "session_id", value: string): Promise<number> {
    const ids = (await select<{ id: string }>(this.unit, `select id from session_file_units where ${column} = ?`, [value])).map((row) => row.id);
    if (ids.length === 0) {
      return 0;
    }
    await dropOwners(this.unit, VectorOwnerKind.FileUnit, ids);
    return await this.unit.delete(SessionFileUnitEntity, column === "file_id" ? { fileId: value } : { sessionId: value });
  }
}
