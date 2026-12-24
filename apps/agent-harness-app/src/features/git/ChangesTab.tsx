import { isAgentError } from "@agent-harness/client-sdk";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon, ChevronRightIcon, EllipsisIcon, GitPullRequestCreateIcon, GitPullRequestIcon, ListIcon, ListTreeIcon, MinusIcon, PlusIcon, RefreshCwIcon, SearchIcon, Undo2Icon } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";

import { useClient } from "../../client/ClientProvider";
import { gitActions, useGitStatus } from "../../client/Git";
import type { GitFile, GitRepoStatus, GitTarget } from "../../client/Git";
import type { GitPrCurrent } from "../../client/PullRequests";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import type { GitBranches } from "../chat/useGitBranches";
import { dockScope } from "../layout/useDockKeys";
import { openGitDiff } from "../layout/Layout";
import type { GitDiffScope } from "../layout/Layout";
import { updateLayout } from "../layout/LayoutStore";
import { Tip, TooltipGroup } from "../sidebar/Tip";
import { pathLabel } from "../workspaces/ProjectCheckouts";
import { GitHistory } from "../workspaces/GitHistory";
import { BranchSwitcher } from "./BranchSwitcher";
import { CommitComposer } from "./CommitComposer";
import type { CommitIntent } from "./CommitComposer";
import { GitRowView } from "./GitFileRow";
import {
  GitCommitPhase, GitDialogPhase, GitFilter, GitPanelEventKind, GitPrimary, GitSection, GitViewMode, INITIAL_GIT_PANEL_STATE,
  filterCount, filterFiles, filterLabel, gitFailureText, primaryAction, reduceGitPanel, rowsOf, sectionsOf, isUntracked,
} from "./GitPanelState";

export type HistoryScope =
  | { readonly sessionId: string; readonly title?: string | undefined }
  | { readonly projectId: string };

const FILTERS: readonly GitFilter[] = [GitFilter.All, GitFilter.Staged, GitFilter.Unstaged, GitFilter.Untracked];
const isFilter = (value: unknown): value is GitFilter => FILTERS.some((one) => one === value);
const failureOf = (error: unknown): string => gitFailureText(isAgentError(error) ? error.code : null, messageOf(error));

export function upstreamText(repo: Pick<GitRepoStatus, "upstream" | "mergeBase" | "state">): string {
  const parts = [repo.upstream === null ? "No upstream branch" : `Ahead ${repo.upstream.ahead}, behind ${repo.upstream.behind} of ${repo.upstream.name}`];
  if (repo.mergeBase !== null && repo.mergeBase.behindBase !== null) parts.push(`${repo.mergeBase.behindBase} behind ${repo.mergeBase.ref}`);
  if (repo.state !== "clean" && repo.state !== "dirty") parts.push(repo.state.replace("_", " "));
  return parts.join(" · ");
}

export function ChangesTab({ projectId, target, branches, repoPath, onRepo, history, historyExpanded, onHistoryExpanded, pr, onOpenPr }: {
  readonly projectId: string;
  readonly target: GitTarget;
  readonly branches: GitBranches;
  readonly repoPath: string | null;
  readonly onRepo: (path: string) => void;
  readonly history: HistoryScope;
  readonly historyExpanded: boolean;
  readonly onHistoryExpanded: (expanded: boolean) => void;
  /** The pull request of the branch, once known: an open one shows a `#number` pill, a missing one `Create PR`. */
  readonly pr: GitPrCurrent | undefined;
  readonly onOpenPr: () => void;
}) {
  const client = useClient();
  const queries = useQueryClient();
  const status = useGitStatus(target, null, { refetchOnWindowFocus: true });
  const [panel, dispatch] = useReducer(reduceGitPanel, INITIAL_GIT_PANEL_STATE);
  const [notice, setNotice] = useState<string | null>(null);
  const requests = useRef(0);
  const branchRepos = branches.list?.repos ?? [];
  const statusRepos = status.data?.repos ?? [];
  const repo = statusRepos.find((one) => one.path === repoPath) ?? statusRepos[0];
  const activePath = repo?.path ?? null;

  // Another repo resets the tab. A blank while the target reloads does not: the message a person typed stays.
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (activePath === null) return;
    if (shown.current !== null && shown.current !== activePath) {
      requests.current += 1;
      dispatch({ kind: GitPanelEventKind.RepoChanged });
      setNotice(null);
    }
    shown.current = activePath;
  }, [activePath]);

  const refreshAll = (): Promise<unknown> => Promise.all([
    queries.invalidateQueries({ queryKey: keys.git.all }),
    queries.invalidateQueries({ queryKey: keys.sessions.all }),
    queries.invalidateQueries({ queryKey: keys.projects.all }),
  ]);
  const files = repo?.files ?? [];
  const actions = activePath === null ? null : gitActions(client, target, activePath);
  const run = async (call: (api: ReturnType<typeof gitActions>) => Promise<unknown>): Promise<boolean> => {
    if (actions === null) return false;
    setNotice(null);
    try {
      await call(actions);
      return true;
    } catch (error) {
      setNotice(failureOf(error));
      return false;
    } finally {
      void refreshAll();
    }
  };
  const open = (diffScope: GitDiffScope, path?: string): void => {
    const scope = dockScope();
    if (scope !== null && activePath !== null) updateLayout(scope, (doc) => openGitDiff(doc, diffScope, { target, repo: activePath, ...(path === undefined ? {} : { path }) }));
  };
  const generate = (): void => {
    if (actions === null) return;
    const requestId = ++requests.current;
    dispatch({ kind: GitPanelEventKind.GenerateStarted, requestId });
    actions.commitMessage(files.some((file) => file.stagedStatus !== null && !isUntracked(file)) ? "staged" : "all").then(
      (result) => dispatch({ kind: GitPanelEventKind.Generated, requestId, message: result.message }),
      (error: unknown) => dispatch({ kind: GitPanelEventKind.GenerateFailed, requestId, message: failureOf(error) }),
    );
  };
  const commit = async (intent: CommitIntent): Promise<void> => {
    if (actions === null) return;
    const requestId = ++requests.current;
    dispatch({ kind: GitPanelEventKind.CommitStarted, requestId });
    try {
      await actions.commit(panel.message, { ...(intent === "amend" ? { amend: true } : {}), ...(intent === "stage_all_commit" ? { stageAll: true } : {}) });
      dispatch({ kind: GitPanelEventKind.Committed, requestId });
    } catch (error) {
      dispatch({ kind: GitPanelEventKind.CommitFailed, requestId, message: failureOf(error) });
      void refreshAll();
      return;
    }
    if (intent === "commit_push") await run((api) => api.sync("push", repo?.upstream === null));
    else void refreshAll();
  };
  const askCommit = (intent: CommitIntent): void => {
    if (intent === "amend") dispatch({ kind: GitPanelEventKind.AmendRequested });
    else void commit(intent);
  };
  const askDiscard = (paths: readonly string[], label: string): void => {
    const includeUntracked = files.some((file) => paths.includes(file.path) && isUntracked(file));
    dispatch({ kind: GitPanelEventKind.DiscardRequested, paths, includeUntracked, label });
  };
  const confirm = (): void => {
    const { dialog } = panel;
    dispatch({ kind: GitPanelEventKind.DialogDismissed });
    if (dialog.phase === GitDialogPhase.Discard) void run((api) => api.discard(dialog.paths, dialog.includeUntracked));
    else if (dialog.phase === GitDialogPhase.Amend) void commit("amend");
  };

  const filtered = filterFiles(files, panel.filter, panel.search);
  const sections = sectionsOf(filtered);
  const allUnstaged = sectionsOf(files).changes.map((file) => file.path);
  const primary = repo === undefined ? GitPrimary.None : primaryAction(files);
  const sectionView = (section: GitSection, list: readonly GitFile[]) => {
    if (list.length === 0) return null;
    const staged = section === GitSection.Staged;
    const collapsed = panel.collapsedSections.has(section);
    const heading = staged ? "STAGED" : "CHANGES";
    return (
      <section key={section} aria-label={heading} data-section={section}>
        <div className="flex h-(--chrome-height) items-center gap-1 pr-1">
          <Tip label={collapsed ? "Expand section" : "Collapse section"}>
            <Button type="button" variant="ghost" aria-expanded={!collapsed} className="h-(--chrome-height) min-w-0 flex-1 justify-start gap-1 rounded-none px-2 text-xs font-medium tracking-wide"
              onClick={() => dispatch({ kind: GitPanelEventKind.SectionToggled, section })}>
              {collapsed ? <ChevronRightIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}{heading} <span data-slot="section-count">{list.length}</span>
            </Button>
          </Tip>
          <Tip label={`Open the diff of all ${staged ? "staged" : "unstaged"} changes`}>
            <Button type="button" variant="ghost" size="xs" onClick={() => open(staged ? "staged" : "unstaged")}>View all diff<span className="sr-only"> of {heading.toLowerCase()}</span></Button>
          </Tip>
          {staged ? (
            <Tip label="Unstage all">
              <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="Unstage all" onClick={() => void run((api) => api.unstage())}><MinusIcon aria-hidden /></Button>
            </Tip>
          ) : (
            <>
              <Tip label="Discard all changes">
                <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="Discard all changes" onClick={() => askDiscard(list.map((file) => file.path), "all changes")}><Undo2Icon aria-hidden /></Button>
              </Tip>
              <Tip label="Stage all">
                <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="Stage all" onClick={() => void run((api) => api.stage())}><PlusIcon aria-hidden /></Button>
              </Tip>
            </>
          )}
        </div>
        {collapsed ? null : (
          <ul aria-label={`${heading} files`}>
            {rowsOf(list, panel.mode, section, panel.collapsedFolders).map((row) => (
              <GitRowView key={row.kind === "folder" ? row.key : row.file.path} row={row} section={section}
                onOpen={(file) => open(staged ? "staged" : "unstaged", file.path)}
                onToggleFolder={(key) => dispatch({ kind: GitPanelEventKind.FolderToggled, key })}
                onStage={(file) => void run((api) => api.stage([file.path]))}
                onUnstage={(file) => void run((api) => api.unstage([file.path]))}
                onDiscard={(file) => askDiscard([file.path], file.path)} />
            ))}
          </ul>
        )}
      </section>
    );
  };

  return (
    <TooltipGroup>
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {branchRepos.length > 1 ? (
        <div role="group" aria-label="Repository" className="flex h-(--chrome-height) shrink-0 items-center gap-1 overflow-x-auto border-b px-2">
          {branchRepos.map((one) => (
            <Button key={one.path} type="button" size="sm" variant={one.path === (activePath ?? branchRepos[0]!.path) ? "secondary" : "ghost"}
              aria-pressed={one.path === (activePath ?? branchRepos[0]!.path)} title={one.path} className="h-(--chrome-control-height) shrink-0" onClick={() => onRepo(one.path)}>
              {pathLabel(one.path)}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="flex h-(--chrome-height) shrink-0 items-center gap-2 border-b px-2">
        <div className="flex min-w-0 flex-1 items-center">
          <BranchSwitcher projectId={projectId} target={target} branches={branches} repoPath={repoPath} />
        </div>
        {pr?.status === "ok" ? (
          <Tip label="Open the pull request">
            <Button type="button" size="sm" variant="outline" data-slot="pr-pill" className="h-(--chrome-control-height) shrink-0 gap-1" aria-label={`Open pull request #${pr.pr.number}`} onClick={onOpenPr}>
              <GitPullRequestIcon aria-hidden />#{pr.pr.number}
            </Button>
          </Tip>
        ) : pr?.status === "none" ? (
          <Tip label="Create a pull request for this branch">
            <Button type="button" size="sm" className="h-(--chrome-control-height) shrink-0 gap-1" onClick={onOpenPr}>
              <GitPullRequestCreateIcon aria-hidden />Create PR
            </Button>
          </Tip>
        ) : null}
        <Tip label="Refresh">
          <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height) shrink-0" aria-label="Refresh" onClick={() => void refreshAll()}>
            <RefreshCwIcon aria-hidden />
          </Button>
        </Tip>
      </div>
      {repo === undefined ? null : <p data-slot="git-upstream" className="shrink-0 truncate border-b px-3 py-1 text-xs text-muted-foreground" title={upstreamText(repo)}>{upstreamText(repo)}</p>}
      {notice === null ? null : <p role="alert" className="shrink-0 border-b px-3 py-1 text-xs text-destructive">{notice}</p>}
      {status.isPending ? <p role="status" className="px-3 py-4 text-sm text-muted-foreground">Loading changes…</p> : status.isError ? (
        <div role="alert" className="flex flex-col items-start gap-2 px-3 py-4 text-sm"><p>{status.error.message}</p><Button type="button" variant="outline" size="sm" onClick={() => void status.refetch()}>Try again</Button></div>
      ) : repo === undefined ? <p className="px-3 py-4 text-sm text-muted-foreground">No Git folders in this scope.</p> : (
        <>
          <CommitComposer state={panel} primary={primary} canGenerate={files.length > 0}
            onMessage={(message) => dispatch({ kind: GitPanelEventKind.MessageChanged, message })} onGenerate={generate}
            onStageAll={() => void run((api) => api.stage())} onCommit={askCommit} />
          <div role="toolbar" aria-label="Changes toolbar" className="flex h-(--chrome-height) shrink-0 items-center gap-1 border-b px-2">
            <DropdownMenu>
              <Tip label="Filter changes">
                <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" className="h-(--chrome-control-height) min-w-0 gap-1" aria-label={`Filter: ${filterLabel(panel.filter)}`} />}>
                  <span className="truncate">{filterLabel(panel.filter)}</span>
                  <Badge variant="secondary" data-slot="filter-count">{filterCount(files, panel.filter)}</Badge>
                  <ChevronDownIcon aria-hidden />
                </DropdownMenuTrigger>
              </Tip>
              <DropdownMenuContent align="start" aria-label="Filter changes">
                <DropdownMenuRadioGroup value={panel.filter} onValueChange={(value) => { if (isFilter(value)) dispatch({ kind: GitPanelEventKind.FilterChanged, filter: value }); }}>
                  {FILTERS.map((one) => <DropdownMenuRadioItem key={one} value={one}>{filterLabel(one)} ({filterCount(files, one)})</DropdownMenuRadioItem>)}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <span className="min-w-0 flex-1" />
            <Tip label="Search changes">
              <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="Search changes" aria-pressed={panel.search !== null} onClick={() => dispatch({ kind: GitPanelEventKind.SearchToggled })}><SearchIcon aria-hidden /></Button>
            </Tip>
            <Tip label="List view">
              <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="List view" aria-pressed={panel.mode === GitViewMode.List} onClick={() => dispatch({ kind: GitPanelEventKind.ModeChanged, mode: GitViewMode.List })}><ListIcon aria-hidden /></Button>
            </Tip>
            <Tip label="Tree view">
              <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="Tree view" aria-pressed={panel.mode === GitViewMode.Tree} onClick={() => dispatch({ kind: GitPanelEventKind.ModeChanged, mode: GitViewMode.Tree })}><ListTreeIcon aria-hidden /></Button>
            </Tip>
            <DropdownMenu>
              <Tip label="More actions">
                <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label="More changes actions" />}><EllipsisIcon aria-hidden /></DropdownMenuTrigger>
              </Tip>
              <DropdownMenuContent align="end" className="w-44" aria-label="Changes actions">
                <DropdownMenuItem onClick={() => void run((api) => api.stage())}>Stage all</DropdownMenuItem>
                <DropdownMenuItem onClick={() => void run((api) => api.unstage())}>Unstage all</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" disabled={allUnstaged.length === 0} onClick={() => askDiscard(allUnstaged, "all changes")}>Discard all</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void run((api) => api.sync("fetch"))}>Fetch</DropdownMenuItem>
                <DropdownMenuItem onClick={() => void run((api) => api.sync("pull"))}>Pull</DropdownMenuItem>
                <DropdownMenuItem onClick={() => void run((api) => api.sync("push", repo.upstream === null))}>Push</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {panel.search === null ? null : (
            <div className="shrink-0 border-b p-2">
              <Input aria-label="Search changes by path" placeholder="Search changes" value={panel.search} onChange={(event) => dispatch({ kind: GitPanelEventKind.SearchChanged, query: event.target.value })} />
            </div>
          )}
          {filtered.length === 0 ? <p role="status" className="px-3 py-4 text-sm text-muted-foreground">{files.length === 0 ? "No changes." : "No files match."}</p> : (
            <>
              {sectionView(GitSection.Staged, sections.staged)}
              {sectionView(GitSection.Changes, sections.changes)}
            </>
          )}
          {repo.truncated ? <p className="px-3 py-1 text-xs text-muted-foreground">Showing the first {files.length} files; {repo.omitted} more are not listed.</p> : null}
        </>
      )}
      <AlertDialog open={panel.dialog.phase !== GitDialogPhase.None} onOpenChange={(next) => { if (!next) dispatch({ kind: GitPanelEventKind.DialogDismissed }); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{panel.dialog.phase === GitDialogPhase.Amend ? "Amend last commit?" : "Discard changes?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {panel.dialog.phase === GitDialogPhase.Amend
                ? "The last commit is rewritten with the staged changes and this message. This changes history that may already be pushed."
                : panel.dialog.phase === GitDialogPhase.Discard ? `This permanently discards ${panel.dialog.label}${panel.dialog.includeUntracked ? " and deletes the untracked files in it" : ""}. It cannot be undone.` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant={panel.dialog.phase === GitDialogPhase.Amend ? "default" : "destructive"} onClick={confirm}>{panel.dialog.phase === GitDialogPhase.Amend ? "Amend" : "Discard"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <section aria-label="History" className="border-t">
        <Tip label={historyExpanded ? "Hide history" : "Show history"}>
          <Button type="button" variant="ghost" aria-expanded={historyExpanded} className="h-(--chrome-height) w-full justify-start gap-1 rounded-none px-2 text-xs font-medium tracking-wide"
            onClick={() => onHistoryExpanded(!historyExpanded)}>
            {historyExpanded ? <ChevronDownIcon aria-hidden /> : <ChevronRightIcon aria-hidden />}HISTORY
          </Button>
        </Tip>
        {historyExpanded ? ("sessionId" in history ? <GitHistory key={history.sessionId} sessionId={history.sessionId} {...(history.title === undefined ? {} : { title: history.title })} /> : <GitHistory key={history.projectId} projectId={history.projectId} />) : null}
      </section>
    </div>
    </TooltipGroup>
  );
}
