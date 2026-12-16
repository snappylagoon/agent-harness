import type { LineageKind } from "@agent-harness/core";
import type { LineageRecord } from "../records";

/** `ILineageRepository`: the lineage rows (`records/Lineage.ts`). Rows are only inserted, never changed. */
export interface ILineageRepository {
  /** Insert the row; the creation time is set when it is null. */
  put(row: LineageRecord): Promise<LineageRecord>;

  /** The rows of one project, oldest first. */
  listByProject(tenant: string, projectId: string): Promise<readonly LineageRecord[]>;

  /** The rows whose child is this one, oldest first. */
  listByChild(tenant: string, kind: LineageKind, id: string): Promise<readonly LineageRecord[]>;

  /** The rows whose parent is this one, oldest first. */
  listByParent(tenant: string, kind: LineageKind, id: string): Promise<readonly LineageRecord[]>;
}
