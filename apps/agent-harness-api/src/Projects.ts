import type { LineageRecord, Project, ProjectRepo } from "@agent-harness/sessions";

/** The wire's project view holds its repos; the host returns them beside the project. */
export function projectView(view: { readonly project: Project; readonly repos: readonly ProjectRepo[] }): Project & { readonly repos: readonly ProjectRepo[] } {
  return { ...view.project, repos: view.repos };
}

/** The wire's lineage row: the two sides are nested objects. */
export function lineageView(row: LineageRecord) {
  return {
    id: row.id,
    projectId: row.projectId,
    parent: { kind: row.parentKind, id: row.parentId },
    child: { kind: row.childKind, id: row.childId },
    origin: row.origin,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}
