import { ChevronDownIcon, ChevronRightIcon, GitPullRequestCreateIcon, RefreshCwIcon } from "lucide-react";

import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";

import { keys } from "../../client/Query";
import type { GitBranches } from "../chat/useGitBranches";
import { pathLabel } from "../workspaces/ProjectCheckouts";
import { GitHistory } from "../workspaces/GitHistory";
import { BranchSwitcher } from "./BranchSwitcher";

export type HistoryScope =
  | { readonly sessionId: string; readonly title?: string | undefined }
  | { readonly projectId: string };

export function ChangesTab({ projectId, branches, repoPath, onRepo, history, historyExpanded, onHistoryExpanded, onCreatePr }: {
  readonly projectId: string;
  readonly branches: GitBranches;
  readonly repoPath: string | null;
  readonly onRepo: (path: string) => void;
  readonly history: HistoryScope;
  readonly historyExpanded: boolean;
  readonly onHistoryExpanded: (expanded: boolean) => void;
  readonly onCreatePr: () => void;
}) {
  const queries = useQueryClient();
  const repos = branches.list?.repos ?? [];
  const refresh = (): void => {
    void queries.invalidateQueries({ queryKey: keys.sessions.all });
    void queries.invalidateQueries({ queryKey: keys.projects.all });
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {repos.length > 1 ? (
        <div role="group" aria-label="Repository" className="flex h-(--chrome-height) shrink-0 items-center gap-1 overflow-x-auto border-b px-2">
          {repos.map((repo) => (
            <Button key={repo.path} type="button" size="sm" variant={repo.path === (repoPath ?? repos[0]!.path) ? "secondary" : "ghost"}
              aria-pressed={repo.path === (repoPath ?? repos[0]!.path)} title={repo.path} className="h-(--chrome-control-height) shrink-0" onClick={() => onRepo(repo.path)}>
              {pathLabel(repo.path)}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="flex h-(--chrome-height) shrink-0 items-center gap-2 border-b px-2">
        <div className="flex min-w-0 flex-1 items-center">
          <BranchSwitcher projectId={projectId} branches={branches} repoPath={repoPath} />
        </div>
        <Button type="button" size="sm" className="h-(--chrome-control-height) shrink-0 gap-1" onClick={onCreatePr}>
          <GitPullRequestCreateIcon aria-hidden />Create PR
        </Button>
        <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height) shrink-0" aria-label="Refresh" onClick={refresh}>
          <RefreshCwIcon aria-hidden />
        </Button>
      </div>
      <p className="px-3 py-4 text-sm text-muted-foreground">Working tree changes will appear here.</p>
      <section aria-label="History" className="border-t">
        <Button type="button" variant="ghost" aria-expanded={historyExpanded} className="h-(--chrome-height) w-full justify-start gap-1 rounded-none px-2 text-xs font-medium tracking-wide"
          onClick={() => onHistoryExpanded(!historyExpanded)}>
          {historyExpanded ? <ChevronDownIcon aria-hidden /> : <ChevronRightIcon aria-hidden />}HISTORY
        </Button>
        {historyExpanded ? ("sessionId" in history ? <GitHistory key={history.sessionId} sessionId={history.sessionId} {...(history.title === undefined ? {} : { title: history.title })} /> : <GitHistory key={history.projectId} projectId={history.projectId} />) : null}
      </section>
    </div>
  );
}
