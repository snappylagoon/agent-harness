import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { cn } from "cn";

import { Badge } from "@/components/ui/badge";

import { useClient } from "../../client/ClientProvider";
import { gitStatusQuery } from "../../client/Git";
import type { GitStatus, GitTarget } from "../../client/Git";
import { useGitPrCurrent } from "../../client/PullRequests";

import { GitBranchTargetKind, useGitBranches } from "../chat/useGitBranches";
import type { GitBranchTarget } from "../chat/useGitBranches";
import { GitSubTab, clearGitHistoryTarget, setGitHistoryExpanded, setRightSidebarGitTab, useRightSidebar } from "../surfaces/RightSidebarState";
import { WorkspacesTab } from "../workspaces/WorkspacesTab";
import { ChangesTab } from "./ChangesTab";
import { PrTab } from "./PrTab";
import { prNeedsAttention } from "./PrTabState";

/** Files with a change in any repo of the target. */
export const changedCount = (status: GitStatus): number => status.repos.reduce((sum, repo) => sum + repo.files.length, 0);

const TABS: readonly { readonly id: GitSubTab; readonly label: string }[] = [
  { id: GitSubTab.Changes, label: "Changes" },
  { id: GitSubTab.Pr, label: "PR" },
  { id: GitSubTab.Worktrees, label: "Worktrees" },
];

export function GitPanel({ projectId, sessionId }: { readonly projectId: string; readonly sessionId?: string | undefined }) {
  const { gitTab, gitHistory, gitHistoryExpanded } = useRightSidebar();
  const [picked, setPicked] = useState<string | null>(null);
  const priorSession = useRef(sessionId);
  useEffect(() => {
    if (priorSession.current !== sessionId) {
      priorSession.current = sessionId;
      clearGitHistoryTarget();
    }
  }, [sessionId]);
  const historyTarget = gitHistory?.projectId === projectId ? gitHistory : null;
  const scopeSession = historyTarget?.sessionId ?? sessionId;
  const target: GitBranchTarget = scopeSession === undefined
    ? { kind: GitBranchTargetKind.Project, projectId, workspace: null }
    : { kind: GitBranchTargetKind.Session, sessionId: scopeSession };
  const branches = useGitBranches(target, false);
  const client = useClient();
  const gitTarget: GitTarget = scopeSession === undefined ? { projectId } : { sessionId: scopeSession };
  const changes = useQuery({ ...gitStatusQuery(client, gitTarget, null), select: changedCount }).data ?? 0;
  const repos = branches.list?.repos ?? [];
  const repo = repos.find((one) => one.path === picked) ?? repos[0];
  // One shared request: the PR sub-tab dot, the PR pill of the Changes tab and the PR tab read the same cached answer.
  const pr = useGitPrCurrent(gitTarget, repo?.path ?? null, { refetchOnWindowFocus: gitTab === GitSubTab.Pr }).data;
  const attention = pr?.status === "ok" && prNeedsAttention(pr.pr);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div role="tablist" aria-label="Git sections" className="flex h-(--chrome-height) shrink-0 items-center gap-1 border-b px-2">
        {TABS.map(({ id, label }) => (
          <button key={id} type="button" role="tab" id={`git-tab-${id}`} aria-selected={gitTab === id} aria-controls={`git-panel-${id}`}
            className={cn("app-tab")} onClick={() => setRightSidebarGitTab(id)}>
            {label}
            {id === GitSubTab.Pr && attention ? <span data-slot="pr-attention" role="img" aria-label="Checks fail or review threads are open" title="Checks fail or review threads are open" className="ml-1 inline-block size-2 rounded-full bg-destructive" /> : null}
            {id === GitSubTab.Changes && changes > 0 ? <Badge variant="secondary" data-slot="changes-count" aria-hidden title={`${changes} changed files`} className="ml-1">{changes}</Badge> : null}
          </button>
        ))}
      </div>
      {TABS.map(({ id, label }) => gitTab !== id ? null : (
        <div key={id} role="tabpanel" id={`git-panel-${id}`} aria-label={label} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {id === GitSubTab.Changes ? (
            <ChangesTab projectId={projectId} target={gitTarget} branches={branches} repoPath={repo?.path ?? null} onRepo={setPicked}
              history={scopeSession === undefined ? { projectId } : { sessionId: scopeSession, title: historyTarget?.title }}
              historyExpanded={gitHistoryExpanded} onHistoryExpanded={setGitHistoryExpanded}
              pr={pr} onOpenPr={() => setRightSidebarGitTab(GitSubTab.Pr)} />
          ) : id === GitSubTab.Pr ? (
            <PrTab projectId={projectId} sessionId={sessionId} target={gitTarget} repoPath={repo?.path ?? null} branch={repo === undefined ? null : repo.current} />
          ) : (
            <WorkspacesTab key={projectId} projectId={projectId} {...(sessionId === undefined ? {} : { sessionId })} />
          )}
        </div>
      ))}
    </div>
  );
}
