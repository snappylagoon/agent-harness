import type { LineageKind } from "@agent-harness/core";
import type { LineageRecord } from "../records";

export interface ILineageRepository {
  put(row: LineageRecord): Promise<LineageRecord>;

  listByProject(tenant: string, projectId: string): Promise<readonly LineageRecord[]>;

  listByChild(tenant: string, kind: LineageKind, id: string): Promise<readonly LineageRecord[]>;

  listByParent(tenant: string, kind: LineageKind, id: string): Promise<readonly LineageRecord[]>;
}
