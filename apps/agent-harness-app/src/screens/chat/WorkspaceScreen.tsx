import { useResolvedWorkspace } from "../../features/navigation/WorkspaceNavigation";
import { PaneHost } from "../../features/layout/PaneHost";
import { useMemo } from "react";
import { GLOBAL_WORKSPACE } from "../../features/navigation/Routes";
export function WorkspaceScreen() {
  const route = useResolvedWorkspace();
  const scope = useMemo(() => route?.scope ?? GLOBAL_WORKSPACE, [route?.scope.kind, route?.scope.id]);
  return route === null ? null : <PaneHost key={`${scope.kind}:${scope.id}`} scope={scope} />;
}
