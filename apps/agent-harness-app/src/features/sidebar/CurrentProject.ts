import { LayoutScopeKind } from "../layout/Constants";
import { useResolvedWorkspace } from "../navigation/WorkspaceNavigation";
export function useSidebarProject(): string | null {
  const route = useResolvedWorkspace();
  return route?.scope.kind === LayoutScopeKind.Project ? route.scope.id : null;
}
