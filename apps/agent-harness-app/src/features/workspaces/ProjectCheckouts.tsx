import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { GitBranchIcon, GitForkIcon, MonitorIcon } from "lucide-react";
import { FadeText } from "@/components/ui/fade-text";
import type { MethodResult } from "@agent-harness/client-sdk";

import { Tip } from "../sidebar/Tip";
import { useClient } from "../../client/ClientProvider";
import { projectGitBranchesApi } from "../../client/GitBranches";
import type { GitBranchList } from "../../client/GitBranches";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";
import { native } from "../../native/Native";

export type ProjectWorkspaceList = MethodResult<"projects.workspaces.list">;
type Workspace = ProjectWorkspaceList["items"][number];
export type Checkout = { readonly workspace: string | null; readonly branches: readonly string[]; readonly worktrees: readonly string[] };

export function useProjectWorkspaceList(projectId: string | null) {
  const client = useClient();
  return useQuery({
    queryKey: keys.projects.workspaces(projectId ?? ""),
    queryFn: () => client.projects.workspaces.list({ projectId: projectId! }),
    enabled: projectId !== null,
    retry: false,
  });
}

export function useProjectBranchList(projectId: string | null) {
  const client = useClient();
  return useQuery({
    queryKey: keys.projects.gitBranches(projectId ?? "", null),
    queryFn: () => projectGitBranchesApi(client).list({ projectId: projectId! }),
    enabled: projectId !== null,
    retry: false,
  });
}

export function pathLabel(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

export function checkoutPathKey(path: string): string {
  const slashed = path.replace(/\\/g, "/").replace(/\/$/, "");
  return /^[a-z]:\//i.test(slashed) || slashed.startsWith("//") ? slashed.toLowerCase() : slashed;
}

export function workspacesBySession(items: readonly Workspace[]): ReadonlyMap<string, Workspace> {
  return new Map(items.flatMap((item) => item.sessions.map((id) => [id, item] as const)));
}

export function workspaceCheckout(name: string, item: Workspace | undefined): Checkout {
  const git = item?.repos.filter((repo) => repo.worktree ?? repo.kind === "git") ?? [];
  return { workspace: name, branches: [...new Set(git.map((repo) => repo.branch ?? "Detached HEAD"))], worktrees: git.map((repo) => repo.path) };
}

export function projectRootCheckout(branches: GitBranchList | undefined, external: ProjectWorkspaceList["external"]): Checkout {
  const repos = branches?.repos ?? [];
  const linked = new Set(external.filter((row) => !row.main && !row.bare && !row.prunable).map((row) => checkoutPathKey(row.path)));
  return {
    workspace: null,
    branches: [...new Set(repos.map((repo) => repo.current ?? "Detached HEAD"))],
    worktrees: repos.flatMap((repo) => linked.has(checkoutPathKey(repo.path)) ? [repo.path] : []),
  };
}

export function useSessionCheckouts(projectId: string | null): (id: string) => Checkout | undefined {
  const workspaces = useProjectWorkspaceList(projectId).data;
  const rootBranches = useProjectBranchList(projectId).data;
  const boundWorkspaces = useMemo(() => workspacesBySession(workspaces?.items ?? []), [workspaces]);
  const rootCheckout = useMemo(() => projectRootCheckout(rootBranches, workspaces?.external ?? []), [rootBranches, workspaces]);
  return (id) => {
    if (workspaces === undefined) return undefined;
    const workspace = boundWorkspaces.get(id);
    if (workspace !== undefined) return workspaceCheckout(workspace.name, workspace);
    return rootCheckout.branches.length === 0 && rootCheckout.worktrees.length === 0 ? undefined : rootCheckout;
  };
}

async function openWorktree(path: string): Promise<void> {
  try {
    if (!(await native.openPath(path))) throw new Error(`Could not open worktree folder ${path}`);
  } catch (error) {
    notifyError(error);
  }
}

export function CheckoutSummary({ checkout, onHistory, branchLast = false, branchTone = "text-primary" }: {
  readonly checkout: Checkout;
  readonly onHistory?: (() => void) | undefined;
  readonly branchLast?: boolean;
  readonly branchTone?: string;
}) {
  const { workspace, branches, worktrees } = checkout;
  if (workspace === null && branches.length === 0 && worktrees.length === 0) return null;
  const heading = [
    workspace === null ? "" : `Workspace: ${workspace}`,
    ...branches.map((branch) => `Branch: ${branch}`),
    ...worktrees.map((path) => `Worktree: ${path}`),
  ].filter(Boolean).join("\n");
  const branch = branches.length === 0 ? null : onHistory === undefined
    ? <span className={`flex min-w-0 flex-1 items-center gap-1 ${branchTone}`}><GitBranchIcon aria-hidden className="size-3 shrink-0" /><span className="truncate"><span className="sr-only">Branch </span>{branches.join(", ")}</span></span>
    : <Tip label="Open Git history"><button type="button" aria-label={`Open Git history: ${branches.join(", ")}`} onClick={onHistory}
        className={`flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded-sm text-left ${branchTone} hover:underline focus-visible:outline focus-visible:outline-offset-[-1px]`}>
        <GitBranchIcon aria-hidden className="size-3 shrink-0" />
        <FadeText className="min-w-0">{branches.join(", ")}</FadeText>
      </button></Tip>;
  return (
    <span data-slot="project-checkout" className="flex min-w-0 items-center gap-1.5 overflow-hidden text-xs text-muted-foreground" title={heading}>
      {workspace === null ? null : <span className="flex min-w-0 flex-1 items-center gap-1"><MonitorIcon aria-hidden className="size-3 shrink-0" /><span className="truncate"><span className="sr-only">Workspace </span>{workspace}</span></span>}
      {branchLast ? null : branch}
      {worktrees.length === 0 ? null : onHistory === undefined
        ? <span className="flex min-w-0 flex-1 items-center gap-1"><GitForkIcon aria-hidden className="size-3 shrink-0" /><span className="truncate"><span className="sr-only">Worktree </span>{worktrees.map(pathLabel).join(", ")}</span></span>
        : worktrees.map((path) => (
          <button key={path} type="button" aria-label={`Open worktree folder: ${path}`} title={path} onClick={() => void openWorktree(path)} className="flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded-sm text-left hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-offset-[-1px]">
            <GitForkIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{pathLabel(path)}</span>
          </button>
        ))}
      {branchLast && branch !== null ? <span className="flex min-w-0 flex-[2]">{branch}</span> : null}
    </span>
  );
}
