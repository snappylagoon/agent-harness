import type { LineageRecord, Project, ProjectRepo } from "@agent-harness/sessions";

export function projectView(view: { readonly project: Project; readonly repos: readonly ProjectRepo[] }): Project & { readonly repos: readonly ProjectRepo[] } {
  return { ...view.project, repos: view.repos };
}

export function lineageView(row: LineageRecord) {
  return {
    id: row.id,
    projectId: row.projectId,
    parent: { kind: row.parentKind, id: row.parentId },
    child: { kind: row.childKind, id: row.childId },
    origin: row.origin,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    checkouts: row.checkouts,
  };
}
