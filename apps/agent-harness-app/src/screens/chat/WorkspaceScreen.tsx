import { useResolvedWorkspace } from "../../features/navigation/WorkspaceNavigation";
import { PaneHost } from "../../features/layout/PaneHost";
import { useMemo } from "react";
import { GLOBAL_WORKSPACE, workspaceLayoutScope } from "../../features/navigation/Routes";
export function WorkspaceScreen() {
  const route = useResolvedWorkspace();
  const { kind, id, sessionId } = route === null ? { ...GLOBAL_WORKSPACE, sessionId: undefined } : workspaceLayoutScope(route);
  const scope = useMemo(() => ({ kind, id, ...(sessionId === undefined ? {} : { sessionId }) }), [kind, id, sessionId]);
  return route === null ? null : <PaneHost scope={scope} />;
}
