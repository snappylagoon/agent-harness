import { useQuery } from "@tanstack/react-query";
import { GitBranchIcon, GitForkIcon, MonitorIcon } from "lucide-react";
import type { MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { projectGitBranchesApi } from "../../client/GitBranches";
import type { GitBranchList } from "../../client/GitBranches";
import { keys } from "../../client/Query";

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

export function CheckoutSummary({ checkout }: { readonly checkout: Checkout }) {
  const { workspace, branches, worktrees } = checkout;
  if (workspace === null && branches.length === 0 && worktrees.length === 0) return null;
  const heading = [
    workspace === null ? "" : `Workspace: ${workspace}`,
    ...branches.map((branch) => `Branch: ${branch}`),
    ...worktrees.map((path) => `Worktree: ${path}`),
  ].filter(Boolean).join("\n");
  return (
    <span data-slot="project-checkout" className="flex min-w-0 items-center gap-1.5 overflow-hidden text-xs text-muted-foreground" title={heading}>
      {workspace === null ? null : <span className="flex min-w-0 flex-1 items-center gap-1"><MonitorIcon aria-hidden className="size-3 shrink-0" /><span className="truncate"><span className="sr-only">Workspace </span>{workspace}</span></span>}
      {branches.length === 0 ? null : <span className="flex min-w-0 flex-1 items-center gap-1 text-primary"><GitBranchIcon aria-hidden className="size-3 shrink-0" /><span className="truncate"><span className="sr-only">Branch </span>{branches.join(", ")}</span></span>}
      {worktrees.length === 0 ? null : <span className="flex min-w-0 flex-1 items-center gap-1"><GitForkIcon aria-hidden className="size-3 shrink-0" /><span className="truncate"><span className="sr-only">Worktree </span>{worktrees.map(pathLabel).join(", ")}</span></span>}
    </span>
  );
}

export function SessionCheckout({ sessionId }: { readonly sessionId: string }) {
  const client = useClient();
  const binding = useQuery({ queryKey: keys.sessions.project(sessionId), queryFn: () => client.sessions.project.get({ sessionId }), retry: false });
  const projectId = binding.data?.project?.id ?? null;
  const workspace = binding.data?.workspace ?? null;
  const inventory = useProjectWorkspaceList(projectId).data;
  const rootBranches = useProjectBranchList(workspace === null ? projectId : null).data;
  if (projectId === null) return null;
  const checkout = workspace === null
    ? projectRootCheckout(rootBranches, inventory?.external ?? [])
    : workspaceCheckout(workspace, inventory?.items.find((item) => item.name === workspace));
  return <CheckoutSummary checkout={checkout} />;
}
