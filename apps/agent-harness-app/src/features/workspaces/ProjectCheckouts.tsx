import { useQuery } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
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

export const CheckoutDisplay = { Full: "full", IconsOnly: "icons_only" } as const;
export type CheckoutDisplay = (typeof CheckoutDisplay)[keyof typeof CheckoutDisplay];

export const checkoutDisplayOf = (containerWidth: number, fullWidth: number): CheckoutDisplay =>
  containerWidth > 0 && fullWidth > containerWidth + 0.5 ? CheckoutDisplay.IconsOnly : CheckoutDisplay.Full;

export type CheckoutMeasure = () => { readonly available: number; readonly needed: number };

const measureCheckoutNodes = (probe: HTMLSpanElement, ghost: HTMLSpanElement): ReturnType<CheckoutMeasure> => ({
  available: probe.clientWidth,
  needed: ghost.scrollWidth,
});

function useCheckoutDisplay(key: string, measureOverride?: CheckoutMeasure): {
  readonly probeRef: (node: HTMLSpanElement | null) => void;
  readonly measureRef: (node: HTMLSpanElement | null) => void;
  readonly display: CheckoutDisplay;
} {
  const probe = useRef<HTMLSpanElement | null>(null);
  const measure = useRef<HTMLSpanElement | null>(null);
  const override = useRef(measureOverride);
  override.current = measureOverride;
  const [display, setDisplay] = useState<CheckoutDisplay>(CheckoutDisplay.Full);
  const read = useCallback(() => {
    const slot = probe.current;
    const ghost = measure.current;
    if (slot === null || ghost === null) return;
    const { available, needed } = override.current !== undefined ? override.current() : measureCheckoutNodes(slot, ghost);
    setDisplay(checkoutDisplayOf(available, needed));
  }, []);
  useLayoutEffect(() => {
    const slot = probe.current;
    const ghost = measure.current;
    if (slot === null || ghost === null) return;
    read();
    if (typeof ResizeObserver === "undefined") return;
    let live = true;
    const sync = () => { if (live) read(); };
    const observer = new ResizeObserver(sync);
    observer.observe(slot);
    observer.observe(ghost);
    void document.fonts?.ready.then(sync);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [key, read]);
  const probeRef = useCallback((node: HTMLSpanElement | null) => { probe.current = node; }, []);
  const measureRef = useCallback((node: HTMLSpanElement | null) => { measure.current = node; }, []);
  return { probeRef, measureRef, display };
}

export function CheckoutSummary({ checkout, onHistory, branchLast = false, branchTone, branchLocked = false, measure }: {
  readonly checkout: Checkout;
  readonly onHistory?: (() => void) | undefined;
  readonly branchLast?: boolean;
  readonly branchTone?: string;
  /** Shows the branch as text, so a press on it falls through to the row. */
  readonly branchLocked?: boolean;
  readonly measure?: CheckoutMeasure;
}) {
  const { workspace, branches, worktrees } = checkout;
  const branchText = branches.join(", ");
  const worktreeText = worktrees.map(pathLabel).join(", ");
  const heading = [
    workspace === null ? "" : `Workspace: ${workspace}`,
    ...branches.map((branch) => `Branch: ${branch}`),
    ...worktrees.map((path) => `Worktree: ${path}`),
  ].filter(Boolean).join("\n");
  const { probeRef, measureRef, display } = useCheckoutDisplay(heading, measure);
  if (workspace === null && branches.length === 0 && worktrees.length === 0) return null;
  const compact = display === CheckoutDisplay.IconsOnly;
  const branch = branches.length === 0 ? null : onHistory === undefined || branchLocked
    ? <span className={`flex min-w-0 items-center gap-1 ${compact ? "shrink-0" : "flex-1"} ${branchTone ?? "text-primary"}`}><GitBranchIcon aria-hidden className="size-3 shrink-0" /><span className={compact ? "sr-only" : "truncate"}><span className="sr-only">Branch </span>{branchText}</span></span>
    : (() => {
        const button = (
          <button type="button" title="" aria-label={`Open Git history: ${branchText}`} onClick={onHistory}
            className={`flex min-h-6 min-w-0 items-center gap-1 rounded-sm text-left ${compact ? "shrink-0" : "flex-1"} ${branchTone ?? "text-primary"} hover:underline focus-visible:outline focus-visible:outline-offset-[-1px]`}>
            <GitBranchIcon aria-hidden className="size-3 shrink-0" />
            {compact ? null : <FadeText className="min-w-0">{branchText}</FadeText>}
          </button>
        );
        return compact ? button : <Tip label={`${heading}\nOpen Git history`} className="whitespace-pre-line">{button}</Tip>;
      })();
  const summary = (
    <span
      data-slot="project-checkout"
      data-display={display}
      className={`flex min-w-0 items-center gap-1.5 overflow-hidden text-xs ${branchTone ?? "text-muted-foreground"}`}
      title={compact ? undefined : heading}
    >
      {workspace === null ? null : <span className={`flex min-w-0 items-center gap-1 ${compact ? "shrink-0" : "flex-1"}`}><MonitorIcon aria-hidden className="size-3 shrink-0" /><span className={compact ? "sr-only" : "truncate"}><span className="sr-only">Workspace </span>{workspace}</span></span>}
      {branchLast ? null : branch}
      {worktrees.length === 0 ? null : onHistory === undefined
        ? <span className={`flex min-w-0 items-center gap-1 ${compact ? "shrink-0" : "flex-1"}`}><GitForkIcon aria-hidden className="size-3 shrink-0" /><span className={compact ? "sr-only" : "truncate"}><span className="sr-only">Worktree </span>{worktreeText}</span></span>
        : worktrees.map((path) => {
          const open = (
          <button key={path} type="button" aria-label={`Open worktree folder: ${path}`} title="" onClick={() => void openWorktree(path)} className={`flex min-h-6 min-w-0 items-center gap-1 rounded-sm text-left hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-offset-[-1px] ${compact ? "shrink-0" : "flex-1"}`}>
            <GitForkIcon aria-hidden className="size-3 shrink-0" />
            {compact ? null : <span className="truncate">{pathLabel(path)}</span>}
          </button>
          );
          return compact ? open : <Tip key={path} label={path}>{open}</Tip>;
        })}
      {branchLast && branch !== null ? (compact ? branch : <span className="flex min-w-0 flex-[2]">{branch}</span>) : null}
    </span>
  );
  return (
    <span className="flex min-w-0 flex-col overflow-hidden">
      <span ref={probeRef} aria-hidden="true" className="pointer-events-none invisible flex h-0 min-w-0 overflow-hidden">
        <span ref={measureRef} className="flex w-max items-center gap-1.5 text-xs whitespace-nowrap">
          {workspace === null ? null : <span className="flex items-center gap-1"><MonitorIcon className="size-3 shrink-0" /><span>{workspace}</span></span>}
          {branchLast || branches.length === 0 ? null : <span className="flex items-center gap-1"><GitBranchIcon className="size-3 shrink-0" /><span>{branchText}</span></span>}
          {worktrees.length === 0 ? null : onHistory === undefined
            ? <span className="flex items-center gap-1"><GitForkIcon className="size-3 shrink-0" /><span>{worktreeText}</span></span>
            : worktrees.map((path) => <span key={path} className="flex items-center gap-1"><GitForkIcon className="size-3 shrink-0" /><span>{pathLabel(path)}</span></span>)}
          {branchLast && branches.length > 0 ? <span className="flex items-center gap-1"><GitBranchIcon className="size-3 shrink-0" /><span>{branchText}</span></span> : null}
        </span>
      </span>
      <span className="flex min-w-0 items-center">
        {compact ? <Tip label={heading} side="bottom" className="whitespace-pre-line"><span className="inline-flex min-w-0 items-center">{summary}</span></Tip> : summary}
      </span>
    </span>
  );
}
