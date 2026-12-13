import { LayoutScopeKind } from "./Constants";
import type { LayoutDoc } from "./Layout";

/** Reserved identity of a project's Tasks pane, independent of any session. */
export const projectTasksPaneId = (projectId: string): string => `tasks:project:${projectId}`;

/** Identity only: safe for Layout's close policy to import without a runtime cycle. */
export const isProjectTasksPane = (doc: LayoutDoc, paneId: string): boolean =>
  doc.scope.kind === LayoutScopeKind.Project && paneId === projectTasksPaneId(doc.scope.id);
