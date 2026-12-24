import { useLocalization } from "@agent-harness/i18n/react";

import type { GitTarget } from "../../client/Git";
import { navigate, pathFor } from "../../router/Router";
import { ISSUES_ROUTE } from "../../screens/issues/paths";
import { GitBranchTargetKind, useGitBranches } from "../chat/useGitBranches";
import type { GitBranchTarget } from "../chat/useGitBranches";
import { IssuesLayout, IssuesView } from "./IssuesView";

/** Where the issues are read: the session of the sidebar, else the project; the repo is the first folder of the target. */
export function useIssuesScope(projectId: string, sessionId: string | undefined): { readonly target: GitTarget; readonly repo: string | null; readonly pending: boolean } {
  const branchTarget: GitBranchTarget = sessionId === undefined
    ? { kind: GitBranchTargetKind.Project, projectId, workspace: null }
    : { kind: GitBranchTargetKind.Session, sessionId };
  const branches = useGitBranches(branchTarget, false);
  return {
    target: sessionId === undefined ? { projectId } : { sessionId },
    repo: branches.list?.repos[0]?.path ?? null,
    pending: branches.list === undefined && branches.pending,
  };
}

/** The Issues tab of the right sidebar. */
export function IssuesPanel({ projectId, sessionId }: { readonly projectId: string; readonly sessionId?: string | undefined }) {
  const { engine } = useLocalization();
  const scope = useIssuesScope(projectId, sessionId);
  if (scope.pending) return <p role="status" className="px-3 py-4 text-sm text-muted-foreground">{engine.t("app.issues.loading")}</p>;
  return <IssuesView target={scope.target} repo={scope.repo} layout={IssuesLayout.Compact} scope={{ projectId, sessionId }} onOpenFullWidth={() => navigate(pathFor(ISSUES_ROUTE, { projectId }))} />;
}
