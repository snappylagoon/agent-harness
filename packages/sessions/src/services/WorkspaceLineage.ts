/**
 * Lineage of task folders: writes and reads the rows of `task_lineage` for the workspace service. A row is written only when a
 * caller names a parent. A failed write never fails the folder create.
 */

import { LineageKind, LineageOrigin } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";

import { newLineage } from "../records";
import type { LineageRecord } from "../records";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";

/** Who a new task folder came from. */
export type LineageParent = { readonly kind: LineageKind; readonly id: string };

/** Write one row: the folder `<project id>/<name>` is the child. Best effort: a failure is swallowed. */
export async function writeFolderLineage(
  uow: ISessionUnitOfWork,
  tenant: string,
  caller: AiCaller,
  projectId: string,
  childKey: string,
  parent: LineageParent | undefined,
  origin: LineageOrigin = LineageOrigin.Manual,
): Promise<void> {
  if (parent === undefined) return;
  try {
    await uow.lineage.put(
      newLineage({ tenant, projectId, parentKind: parent.kind, parentId: parent.id, childKind: LineageKind.TaskFolder, childId: childKey, origin, createdBy: caller.id }),
    );
    await uow.commit();
  } catch {
    // the lineage is a record of history: the folder itself was made
  }
}

/** The rows of a project, oldest first, as plain records. */
export async function readProjectLineage(uow: ISessionUnitOfWork, tenant: string, projectId: string): Promise<readonly LineageRecord[]> {
  return (await uow.lineage.listByProject(tenant, projectId)).map((row) => ({ ...row }));
}
