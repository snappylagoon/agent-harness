
import { LineageKind, LineageOrigin } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";

import { newLineage } from "../records";
import type { LineageRecord } from "../records";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import type { WorkspaceCreated } from "./ProjectWorkspaces";

export type LineageParent = { readonly kind: LineageKind; readonly id: string };

export async function writeFolderLineage(
  uow: ISessionUnitOfWork,
  tenant: string,
  caller: AiCaller,
  projectId: string,
  workspace: WorkspaceCreated,
  folderCreated: boolean,
  parent: LineageParent | undefined,
  origin: LineageOrigin = LineageOrigin.Manual,
): Promise<void> {
  if (parent === undefined && !folderCreated && !workspace.repos.some((repo) => repo.created)) return;
  const source = parent ?? { kind: LineageKind.Project, id: projectId };
  const checkouts = workspace.repos.flatMap((repo) => repo.mode === "worktree" && repo.created
    ? [{ repo: repo.name, path: repo.path, branch: repo.branch, branchCreated: repo.base !== null }]
    : []);
  try {
    await uow.lineage.put(
      newLineage({ tenant, projectId, parentKind: source.kind, parentId: source.id, childKind: LineageKind.TaskFolder, childId: `${projectId}/${workspace.name}`, origin, createdBy: caller.id, checkouts }),
    );
    await uow.commit();
  } catch (error) {
    await uow.rollback();
    console.warn(`Could not record workspace ${workspace.name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function readProjectLineage(uow: ISessionUnitOfWork, tenant: string, projectId: string): Promise<readonly LineageRecord[]> {
  return (await uow.lineage.listByProject(tenant, projectId)).map((row) => ({ ...row }));
}
