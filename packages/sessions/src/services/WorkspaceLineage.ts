
import { LineageKind, LineageOrigin } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";

import { newLineage } from "../records";
import type { LineageRecord } from "../records";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";

export type LineageParent = { readonly kind: LineageKind; readonly id: string };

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
  }
}

export async function readProjectLineage(uow: ISessionUnitOfWork, tenant: string, projectId: string): Promise<readonly LineageRecord[]> {
  return (await uow.lineage.listByProject(tenant, projectId)).map((row) => ({ ...row }));
}
