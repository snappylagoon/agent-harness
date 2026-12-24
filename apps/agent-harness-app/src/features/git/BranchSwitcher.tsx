import { isAgentError } from "@agent-harness/client-sdk";
import { useQueryClient } from "@tanstack/react-query";
import { CheckIcon, ChevronDownIcon, FolderOpenIcon, GitBranchIcon, PlusIcon } from "lucide-react";
import { useReducer, useRef } from "react";

import { Button } from "@/components/ui/button";
import { FadeText } from "@/components/ui/fade-text";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";

import { GitBranchEventKind, GitBranchPhase, DETACHED_LABEL, NO_BRANCHES_TEXT, SEARCH_BRANCHES_TEXT, gitBranchChipView } from "../chat/GitBranchChipState";
import type { GitBranches } from "../chat/useGitBranches";
import { gitActions } from "../../client/Git";
import type { GitTarget } from "../../client/Git";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { native } from "../../native/Native";
import { Tip } from "../sidebar/Tip";
import { checkoutPathKey, pathLabel, useProjectWorkspaceList } from "../workspaces/ProjectCheckouts";
import { BranchCreateEventKind, BranchCreatePhase, INITIAL_BRANCH_CREATE, gitFailureText, reduceBranchCreate } from "./GitPanelState";

export const PROJECT_CHECKOUT_LABEL = "Project checkout";
export const NOT_CHECKED_OUT_LABEL = "Not checked out";

export function checkoutLocation(path: string | null, workspaces: ReadonlyMap<string, string>, current: boolean): string {
  if (path === null) return NOT_CHECKED_OUT_LABEL;
  return workspaces.get(checkoutPathKey(path)) ?? (current ? PROJECT_CHECKOUT_LABEL : pathLabel(path));
}

export const CREATE_BRANCH_TEXT = "Create branch…";
export const NEW_BRANCH_NAME_TEXT = "New branch name";

export function BranchSwitcher({ projectId, target, branches, repoPath }: {
  readonly projectId: string;
  readonly target: GitTarget;
  readonly branches: GitBranches;
  readonly repoPath: string | null;
}) {
  const search = useRef<HTMLInputElement>(null);
  const client = useClient();
  const queries = useQueryClient();
  const [creating, dispatchCreate] = useReducer(reduceBranchCreate, INITIAL_BRANCH_CREATE);
  const workspaces = useProjectWorkspaceList(projectId).data;
  const places = new Map((workspaces?.items ?? []).flatMap((workspace) =>
    workspace.repos.filter((repo) => repo.worktree ?? repo.kind === "git").map((repo) => [checkoutPathKey(repo.path), workspace.name] as const),
  ));
  const { list, state, dispatch, pick } = branches;
  const view = gitBranchChipView(list, state, false);
  const repo = list?.repos.find((one) => one.path === repoPath) ?? list?.repos[0];
  if (view === null || repo === undefined) {
    return <Button type="button" variant="outline" size="sm" disabled className="h-(--chrome-control-height) min-w-0 gap-1"><GitBranchIcon aria-hidden />{branches.pending ? "Loading…" : "No Git branches"}</Button>;
  }
  const label = repo.current ?? DETACHED_LABEL;
  const rows = view.repos.find((one) => one.path === repo.path)?.rows ?? [];
  const create = (): void => {
    if (creating.phase === BranchCreatePhase.Creating || creating.name.trim() === "") return;
    const name = creating.name.trim();
    dispatchCreate({ kind: BranchCreateEventKind.Submitted });
    gitActions(client, target, repo.path).createBranch(name, { checkout: true }).then(
      () => {
        dispatchCreate({ kind: BranchCreateEventKind.Created });
        dispatch({ kind: GitBranchEventKind.Closed });
        return Promise.all([queries.invalidateQueries({ queryKey: keys.sessions.all }), queries.invalidateQueries({ queryKey: keys.projects.all }), queries.invalidateQueries({ queryKey: keys.git.all })]);
      },
      (error: unknown) => dispatchCreate({ kind: BranchCreateEventKind.Failed, message: gitFailureText(isAgentError(error) ? error.code : null, messageOf(error)) }),
    );
  };
  const byName = new Map(repo.branches.map((row) => [row.name, row] as const));
  return (
    <Popover open={state.phase !== GitBranchPhase.Closed} onOpenChange={(open) => dispatch({ kind: open ? GitBranchEventKind.Opened : GitBranchEventKind.Closed })}>
      <Tip label="Switch or create branch">
        <PopoverTrigger render={<Button type="button" variant="outline" size="sm" className="h-(--chrome-control-height) min-w-0 max-w-full gap-1" aria-label={`Git branch: ${label}`} data-slot="branch-switcher" />}>
          <GitBranchIcon aria-hidden />
          <FadeText className="min-w-0">{label}</FadeText>
          <ChevronDownIcon aria-hidden />
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="start" initialFocus={search} className="w-[min(22rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0">
        <div className="border-b p-2">
          <Input ref={search} placeholder={SEARCH_BRANCHES_TEXT} aria-label={SEARCH_BRANCHES_TEXT} value={state.phase === GitBranchPhase.Closed ? "" : state.query} onChange={(event) => dispatch({ kind: GitBranchEventKind.QueryChanged, query: event.target.value })} />
        </div>
        {rows.length === 0 ? <p className="px-3 py-2 text-xs text-muted-foreground">{NO_BRANCHES_TEXT}</p> : (
          <ul aria-label="Local branches" className="max-h-72 overflow-y-auto">
            {rows.map((row) => {
              const source = byName.get(row.name);
              const path = row.current ? repo.path : row.takenBy;
              const location = checkoutLocation(path, places, row.current);
              return (
                <li key={row.name} data-branch={row.name} data-current={row.current} className="flex min-h-(--chrome-height) min-w-0 items-center gap-1 px-1">
                  <button type="button" disabled={row.disabled || row.current || source === undefined} aria-current={row.current || undefined}
                    title={row.reason ?? undefined}
                    className="flex min-h-(--chrome-control-height) min-w-0 flex-1 items-center gap-2 rounded-sm px-2 text-left text-sm hover:bg-muted focus-visible:outline focus-visible:outline-offset-[-1px] disabled:opacity-60"
                    onClick={() => pick(repo.path, row.name)}>
                    <span aria-hidden className="size-4 shrink-0">{row.current ? <CheckIcon className="size-4" /> : null}</span>
                    <span className="min-w-0 flex-1 truncate">{row.name}</span>
                    {row.current ? <span className="sr-only">Current branch</span> : null}
                    {row.switching ? <Spinner aria-label="Switching" /> : null}
                    <span className="max-w-32 shrink-0 truncate rounded-sm border px-1 text-xs leading-4 text-muted-foreground" title={path ?? undefined}>{location}</span>
                  </button>
                  {path === null ? null : (
                    <Tip label="Open folder">
                      <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height) shrink-0" aria-label={`Open folder for ${row.name}`} onClick={() => void native.openPath(path)}>
                        <FolderOpenIcon aria-hidden />
                      </Button>
                    </Tip>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <form className="flex flex-col gap-1 border-t p-2" aria-label={CREATE_BRANCH_TEXT} onSubmit={(event) => { event.preventDefault(); create(); }}>
          <div className="flex items-center gap-1">
            <Input placeholder={NEW_BRANCH_NAME_TEXT} aria-label={NEW_BRANCH_NAME_TEXT} value={creating.name} aria-invalid={creating.phase === BranchCreatePhase.Failed || undefined}
              onChange={(event) => dispatchCreate({ kind: BranchCreateEventKind.NameChanged, name: event.target.value })} />
            <Button type="submit" size="sm" variant="outline" className="h-(--chrome-control-height) shrink-0 gap-1" disabled={creating.phase === BranchCreatePhase.Creating || creating.name.trim() === ""}>
              {creating.phase === BranchCreatePhase.Creating ? <Spinner aria-label="Creating" /> : <PlusIcon aria-hidden />}{CREATE_BRANCH_TEXT}
            </Button>
          </div>
          {creating.phase === BranchCreatePhase.Failed ? <p role="alert" className="text-xs text-destructive">{creating.message}</p> : null}
        </form>
        {view.error === null ? null : <div role="alert" className="border-t px-3 py-2 text-xs text-destructive">{view.error}</div>}
      </PopoverContent>
    </Popover>
  );
}
