import { openFilePane, openTranscriptFilePane } from "../layout/Layout";
import { updateLayout } from "../layout/LayoutStore";
import { dockScope } from "../layout/useDockKeys";
import type { FileLinkTarget } from "../markdown/FileLink";

export function openFile(projectId: string, path: string, sessionId?: string): void {
  const scope = dockScope();
  if (scope !== null) {
    updateLayout(scope, (doc) => openFilePane(doc, projectId, path, sessionId));
  }
}

export function openTranscriptFile(sessionId: string, turnId: string, target: FileLinkTarget): void {
  const scope = dockScope();
  if (scope !== null) {
    updateLayout(scope, (doc) => openTranscriptFilePane(doc, sessionId, turnId, target.path, target.position));
  }
}
