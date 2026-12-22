import { useState } from "react";
import { cn } from "cn";

import { GitBranchTargetKind, useGitBranches } from "../chat/useGitBranches";
import type { GitBranchTarget } from "../chat/useGitBranches";
import { GitSubTab, setGitHistoryExpanded, setRightSidebarGitTab, useRightSidebar } from "../surfaces/RightSidebarState";
import { WorkspacesTab } from "../workspaces/WorkspacesTab";
import { ChangesTab } from "./ChangesTab";
import { PrTab } from "./PrTab";

const TABS: readonly { readonly id: GitSubTab; readonly label: string }[] = [
  { id: GitSubTab.Changes, label: "Changes" },
  { id: GitSubTab.Pr, label: "PR" },
  { id: GitSubTab.Worktrees, label: "Worktrees" },
];

export function GitPanel({ projectId, sessionId }: { readonly projectId: string; readonly sessionId?: string | undefined }) {
  const { gitTab, gitHistory, gitHistoryExpanded } = useRightSidebar();
  const [picked, setPicked] = useState<string | null>(null);
  const historyTarget = gitHistory?.projectId === projectId ? gitHistory : null;
  const scopeSession = historyTarget?.sessionId ?? sessionId;
  const target: GitBranchTarget = scopeSession === undefined
    ? { kind: GitBranchTargetKind.Project, projectId, workspace: null }
    : { kind: GitBranchTargetKind.Session, sessionId: scopeSession };
  const branches = useGitBranches(target, false);
  const repos = branches.list?.repos ?? [];
  const repo = repos.find((one) => one.path === picked) ?? repos[0];
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div role="tablist" aria-label="Git sections" className="flex h-(--chrome-height) shrink-0 items-center gap-1 border-b px-2">
        {TABS.map(({ id, label }) => (
          <button key={id} type="button" role="tab" id={`git-tab-${id}`} aria-selected={gitTab === id} aria-controls={`git-panel-${id}`}
            className={cn("app-tab")} onClick={() => setRightSidebarGitTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {TABS.map(({ id, label }) => gitTab !== id ? null : (
        <div key={id} role="tabpanel" id={`git-panel-${id}`} aria-labelledby={`git-tab-${id}`} aria-label={label} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {id === GitSubTab.Changes ? (
            <ChangesTab projectId={projectId} branches={branches} repoPath={repo?.path ?? null} onRepo={setPicked}
              history={scopeSession === undefined ? { projectId } : { sessionId: scopeSession, title: historyTarget?.title }}
              historyExpanded={gitHistoryExpanded} onHistoryExpanded={setGitHistoryExpanded}
              onCreatePr={() => setRightSidebarGitTab(GitSubTab.Pr)} />
          ) : id === GitSubTab.Pr ? (
            <PrTab repoPath={repo?.path ?? null} branch={repo === undefined ? null : repo.current} />
          ) : (
            <WorkspacesTab key={projectId} projectId={projectId} {...(sessionId === undefined ? {} : { sessionId })} />
          )}
        </div>
      ))}
    </div>
  );
}
