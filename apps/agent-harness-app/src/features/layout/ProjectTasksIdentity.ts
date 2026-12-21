import { LayoutScopeKind } from "./Constants";
import type { LayoutDoc } from "./Layout";

export const projectTasksPaneId = (projectId: string): string => `tasks:project:${projectId}`;

export const isProjectTasksPane = (doc: LayoutDoc, paneId: string): boolean =>
  doc.scope.kind === LayoutScopeKind.Project && paneId === projectTasksPaneId(doc.scope.id);
