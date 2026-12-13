import { LayoutScopeKind } from "../layout/Constants";
import { useResolvedWorkspace } from "../navigation/WorkspaceNavigation";
/** Compatibility selector; the accepted URL is its only source. */
export function useSidebarProject(): string | null {
  const route = useResolvedWorkspace();
  return route?.scope.kind === LayoutScopeKind.Project ? route.scope.id : null;
}
