import type { LineageRecord, Project, ProjectRepo } from "@agent-harness/sessions";
import type { TrackerPin } from "@agent-harness/sessions/services";

export type ProjectContextView = {
  readonly contextFiles: readonly string[];
  readonly skills: readonly string[];
};

export function projectView(view: {
  readonly project: Project;
  readonly repos: readonly ProjectRepo[];
  readonly tracker?: TrackerPin | null;
  readonly projectContext?: ProjectContextView;
}): Project & { readonly repos: readonly ProjectRepo[]; readonly tracker?: TrackerPin | null; readonly projectContext?: ProjectContextView } {
  return {
    ...view.project,
    repos: view.repos,
    ...(view.tracker === undefined ? {} : { tracker: view.tracker }),
    ...(view.projectContext === undefined ? {} : { projectContext: view.projectContext }),
  };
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
