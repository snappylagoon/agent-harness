import { openFilePane } from "../layout/Layout";
import { updateLayout } from "../layout/LayoutStore";
import { dockScope } from "../layout/useDockKeys";

export function openFile(projectId: string, path: string, sessionId?: string): void {
  const scope = dockScope();
  if (scope !== null) {
    updateLayout(scope, (doc) => openFilePane(doc, projectId, path, sessionId));
  }
}
