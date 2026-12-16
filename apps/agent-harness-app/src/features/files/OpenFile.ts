import { openFilePane } from "../layout/Layout";
import { updateLayout } from "../layout/LayoutStore";
import { dockScope } from "../layout/useDockKeys";

/** The command "open this file" (`sessionId`: the session whose task folder holds it): the dock opens (or focuses) the file's tab in its main area. Without a dock on screen nothing happens. */
export function openFile(projectId: string, path: string, sessionId?: string): void {
  const scope = dockScope();
  if (scope !== null) {
    updateLayout(scope, (doc) => openFilePane(doc, projectId, path, sessionId));
  }
}
