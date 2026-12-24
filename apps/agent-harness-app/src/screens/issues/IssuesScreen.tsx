import { ArrowLeftIcon } from "lucide-react";

import { useLocalization } from "@agent-harness/i18n/react";

import { Button } from "@/components/ui/button";

import { LayoutScopeKind } from "../../features/layout/Constants";
import { IssuesLayout, IssuesView } from "../../features/issues/IssuesView";
import { useIssuesScope } from "../../features/issues/IssuesPanel";
import { workspacePath } from "../../features/navigation/Routes";
import { navigate } from "../../router/Router";

/** The Issues of a project at full width: the list and the detail side by side under a chrome header row. */
export function IssuesScreen({ projectId }: { readonly projectId: string }) {
  const { engine } = useLocalization();
  const scope = useIssuesScope(projectId, undefined);
  return (
    <main aria-label={engine.t("app.issues.tab")} className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className="flex h-(--chrome-height) shrink-0 items-center gap-2 border-b px-2">
        <Button type="button" variant="ghost" size="xs" className="h-(--chrome-control-height) gap-1" onClick={() => navigate(workspacePath({ kind: LayoutScopeKind.Project, id: projectId }))}><ArrowLeftIcon aria-hidden />{engine.t("app.issues.backToProject")}</Button>
        <h1 className="min-w-0 truncate text-sm font-medium">{engine.t("app.issues.tab")}</h1>
      </header>
      <IssuesView target={scope.target} repo={scope.pending ? null : scope.repo} layout={IssuesLayout.Wide} scope={{ projectId }} />
    </main>
  );
}
