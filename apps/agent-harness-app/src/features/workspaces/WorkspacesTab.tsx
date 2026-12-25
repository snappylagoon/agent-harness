import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LineageKind } from "@agent-harness/protocol";
import { FolderOpenIcon, GitForkIcon, Trash2 } from "lucide-react";
import { useEffect, useMemo, useReducer, useState } from "react";

import { Button } from "@/components/ui/button";
import { listAllSessions } from "../sessions/ListAll";
import { Tip } from "../sidebar/Tip";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { formatTime } from "../../lib/Format";
import { notifyError, notifySuccess } from "../../lib/Toast";
import { native } from "../../native/Native";
import { Link, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { useProjectWorkspaceList, type ProjectWorkspaceList } from "./ProjectCheckouts";
import { CreateWorkspaceDialog } from "./CreateWorkspaceDialog";
import { RemoveWorkspaceDialog } from "./RemoveWorkspaceDialog";
import { EXTERNAL_SECTION_HINT, EXTERNAL_SECTION_LABEL, externalRows, middleTruncate, warningLine, workspaceRows, workspacesView } from "./WorkspaceRows";
import type { ExternalRow, ExternalWorktreeItem, WorkspaceListItem, WorkspaceRepoRow, WorkspaceRow, WorkspaceStatusItem } from "./WorkspaceRows";
import {
  SessionWorktreeDisposition,
  WorkspaceCleanupEventKind,
  WorkspaceCleanupStatus,
  buildSessionLogGroups,
  cleanableWorkspaces,
  formatCleanMergedReceipt,
  initialWorkspaceCleanup,
  preservedWorkspacesSummary,
  reduceWorkspaceCleanup,
  workspaceNameOfChild,
} from "./WorkspaceSessionLog";
import type { SessionLogEntryView, SessionLogGroupView } from "./WorkspaceSessionLog";
import { WorkspacesEventKind, WorkspacesStatus, initialWorkspaces, reduceWorkspaces } from "./WorkspacesState";


const BADGE = "shrink-0 rounded-sm border px-1 text-xs leading-4 text-muted-foreground";

function dispositionBadgeClass(disposition: SessionWorktreeDisposition): string {
  switch (disposition) {
    case SessionWorktreeDisposition.Unmerged:
      return "shrink-0 rounded-sm border border-amber-500/40 bg-amber-500/10 px-1 text-xs leading-4 text-foreground";
    case SessionWorktreeDisposition.Dirty:
      return "shrink-0 rounded-sm border border-destructive/40 bg-destructive/10 px-1 text-xs leading-4 text-foreground";
    case SessionWorktreeDisposition.InUse:
      return "shrink-0 rounded-sm border border-primary/40 bg-primary/10 px-1 text-xs leading-4 text-foreground";
    case SessionWorktreeDisposition.MergedClean:
    case SessionWorktreeDisposition.Removed:
      return BADGE;
  }
}

function RepoChip({ repo }: { readonly repo: WorkspaceRepoRow }) {
  const ahead = repo.ahead !== null && repo.ahead > 0 ? `\u2191${repo.ahead}` : null;
  const behind = repo.behind !== null && repo.behind > 0 ? `\u2193${repo.behind}` : null;
  return (
    <span className="flex min-w-0 shrink items-center gap-1" title={`${repo.name}: ${repo.branch ?? "no branch"}`}>
      <span className="truncate rounded-sm bg-muted px-1 text-xs leading-4">{repo.branch ?? repo.name}</span>
      {repo.dirty ? <span className={BADGE}>dirty</span> : null}
      {ahead === null ? null : <span className={BADGE}>{ahead}</span>}
      {behind === null ? null : <span className={BADGE}>{behind}</span>}
    </span>
  );
}

function Row({ row, workspace, onRemove }: { readonly row: WorkspaceRow; readonly workspace: ProjectWorkspaceList["items"][number] | undefined; readonly onRemove: (name: string) => void }) {
  const trees = workspace?.repos.filter((repo) => repo.worktree ?? repo.kind === "git") ?? [];
  return (
    <li role="listitem" data-phase={row.phase} className="min-w-0">
      <div className="flex h-(--chrome-height) min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap px-2 text-sm">
        <span className="min-w-0 shrink truncate font-medium" title={row.name}>
          {row.name}
        </span>
        {row.phaseLabel === null ? null : <span className={BADGE}>{row.phaseLabel}</span>}
        <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
          {row.repos.map((repo) => (
            <RepoChip key={repo.name} repo={repo} />
          ))}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground" title="Sessions in this workspace">
          {row.sessionCount}
        </span>
        <Tip label="Remove workspace">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-(--chrome-control-height) w-(--chrome-control-height) shrink-0"
            aria-label={`Remove workspace ${row.name}`}
            onClick={() => onRemove(row.name)}
          >
            <Trash2 aria-hidden />
          </Button>
        </Tip>
      </div>
      {trees.map((repo) => (
        <div key={repo.name} className="flex min-w-0 items-center gap-1.5 px-2 pl-4 text-xs text-muted-foreground">
          <GitForkIcon aria-hidden className="size-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={repo.path}>{repo.path}</span>
          <Tip label="Open worktree folder">
            <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height) shrink-0" aria-label={`Open ${repo.name} worktree in ${row.name}`} onClick={() => void native.openPath(repo.path)}><FolderOpenIcon aria-hidden /></Button>
          </Tip>
        </div>
      ))}
    </li>
  );
}

const PATH_MAX = 40;

function ExternalItem({ row }: { readonly row: ExternalRow }) {
  return (
    <li role="listitem" data-external className="flex h-(--chrome-height) min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap px-2 text-sm">
      <span className="min-w-0 shrink truncate font-medium" title={row.repo}>
        {row.repo}
      </span>
      <span className="min-w-0 shrink truncate rounded-sm bg-muted px-1 text-xs leading-4" title={row.branchLabel}>
        {row.branchLabel}
      </span>
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={row.path}>
        {middleTruncate(row.path, PATH_MAX)}
      </span>
      {row.badges.map((badge) => (
        <span key={badge} className={BADGE}>
          {badge}
        </span>
      ))}
    </li>
  );
}

function SessionLogEntry({
  entry,
  onRemove,
}: {
  readonly entry: SessionLogEntryView;
  readonly onRemove: (name: string) => void;
}) {
  return (
    <li data-slot="session-worktree-entry" data-disposition={entry.disposition} className="flex min-w-0 flex-col gap-0.5 pl-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate font-medium" title={entry.workspace}>
          {entry.workspace}
        </span>
        <span className={dispositionBadgeClass(entry.disposition)}>{entry.badgeLabel}</span>
        <time className="shrink-0 text-muted-foreground" dateTime={entry.createdAt}>
          {formatTime(entry.createdAt)}
        </time>
        {entry.present ? (
          <Tip label="Remove workspace">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-(--chrome-control-height) shrink-0"
              aria-label={`Remove logged workspace ${entry.workspace}`}
              onClick={() => onRemove(entry.workspace)}
            >
              <Trash2 aria-hidden />
            </Button>
          </Tip>
        ) : null}
      </div>
      {entry.checkouts.map((checkout) => (
        <span key={`${checkout.repo}|${checkout.path}`} className="flex min-w-0 items-center gap-1 text-muted-foreground" title={checkout.path}>
          <GitForkIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{checkout.repo} · {checkout.branch ?? "Detached HEAD"}</span>
          {checkout.branchCreated ? <span className={BADGE}>new branch</span> : null}
        </span>
      ))}
    </li>
  );
}

function SessionLogGroup({
  projectId,
  group,
  cleaning,
  onCleanNames,
  onRemove,
}: {
  readonly projectId: string;
  readonly group: SessionLogGroupView;
  readonly cleaning: boolean;
  readonly onCleanNames: (names: readonly string[]) => void;
  readonly onRemove: (name: string) => void;
}) {
  const sessionLabel = group.sessionTitle !== null && group.sessionTitle.trim() !== "" ? group.sessionTitle : "Originating session";
  return (
    <li data-slot="session-worktree-group" className="flex min-w-0 flex-col gap-1 border-b pb-2 last:border-b-0 last:pb-0">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium text-muted-foreground">
          {group.parentKind === LineageKind.Session ? (
            <Link to={pathFor(SESSION_ROUTE, { id: group.parentId })} className="underline hover:text-foreground" title={group.parentId}>
              {sessionLabel}
            </Link>
          ) : group.parentKind === LineageKind.Project ? (
            "Project"
          ) : (
            <span title={group.parentId}>{workspaceNameOfChild(projectId, group.parentId)}</span>
          )}
        </span>
        <span className="shrink-0 text-muted-foreground">
          {group.entries.length === 1 ? "1 worktree" : `${group.entries.length} worktrees`}
        </span>
        {group.cleanableNames.length > 0 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={cleaning}
            className="h-(--chrome-control-height) shrink-0 text-xs"
            aria-label={`Clean merged for ${sessionLabel}`}
            onClick={() => onCleanNames(group.cleanableNames)}
          >
            Clean merged ({group.cleanableNames.length})
          </Button>
        ) : null}
      </div>
      <ul className="flex flex-col gap-1.5">
        {group.entries.map((entry) => (
          <SessionLogEntry key={`${group.groupKey}|${entry.workspace}`} entry={entry} onRemove={onRemove} />
        ))}
      </ul>
    </li>
  );
}

function WorkspaceHistory({
  projectId,
  items,
  statusItems,
  cleaning,
  onCleanNames,
  onRemove,
}: {
  readonly projectId: string;
  readonly items: readonly WorkspaceListItem[];
  readonly statusItems: readonly WorkspaceStatusItem[] | undefined;
  readonly cleaning: boolean;
  readonly onCleanNames: (names: readonly string[]) => void;
  readonly onRemove: (name: string) => void;
}) {
  const client = useClient();
  const [open, setOpen] = useState(false);
  const history = useQuery({
    queryKey: keys.projects.workspaceLineage(projectId),
    queryFn: () => client.projects.workspaces.lineage({ projectId }),
    enabled: open,
    retry: false,
  });
  const sessions = useQuery({
    queryKey: keys.sessions.list({ project: projectId }),
    queryFn: () => listAllSessions(client, { projectId }),
    enabled: open,
    retry: false,
  });
  const groups = useMemo(
    () =>
      buildSessionLogGroups({
        projectId,
        lineage: history.data?.items ?? [],
        list: items,
        status: statusItems,
        sessions: sessions.data,
      }),
    [projectId, history.data, items, statusItems, sessions.data],
  );

  return (
    <details className="border-t px-2 py-2 text-xs" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-medium">Session worktree log</summary>
      {history.isFetching ? <p role="status" className="pt-2 text-muted-foreground">Loading workspace history</p> : null}
      {history.isError ? (
        <p role="alert" className="pt-2 text-muted-foreground">
          Could not load workspace history.{" "}
          <button type="button" className="underline" onClick={() => void history.refetch()}>
            Retry
          </button>
        </p>
      ) : null}
      {history.isSuccess && groups.length === 0 ? <p className="pt-2 text-muted-foreground">No workspace creation records.</p> : null}
      {open && groups.length > 0 ? (
        <ul aria-label="Session worktree log" className="mt-2 flex flex-col gap-2">
          {groups.map((group) => (
            <SessionLogGroup
              key={group.groupKey}
              projectId={projectId}
              group={group}
              cleaning={cleaning}
              onCleanNames={onCleanNames}
              onRemove={onRemove}
            />
          ))}
        </ul>
      ) : null}
    </details>
  );
}

export function WorkspacesTab({ projectId, sessionId }: { readonly projectId: string; readonly sessionId?: string }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(reduceWorkspaces<WorkspaceListItem>, undefined, initialWorkspaces<WorkspaceListItem>);
  const [cleanupState, dispatchCleanup] = useReducer(reduceWorkspaceCleanup, undefined, initialWorkspaceCleanup);
  const list = useProjectWorkspaceList(projectId);
  const status = useQuery({ queryKey: keys.projects.workspaceStatus(projectId), queryFn: () => client.projects.workspaces.status({ projectId }), retry: false });

  useEffect(() => {
    const requestId = state.requestId + 1;
    if (list.status === "success") {
      dispatch({ kind: WorkspacesEventKind.Refresh });
      dispatch({ kind: WorkspacesEventKind.Loaded, requestId, items: list.data.items as readonly WorkspaceListItem[] });
    } else if (list.status === "error") {
      dispatch({ kind: WorkspacesEventKind.Refresh });
      dispatch({ kind: WorkspacesEventKind.Failed, requestId, error: { code: "list_failed", message: messageOf(list.error) } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.dataUpdatedAt, list.errorUpdatedAt]);

  const [dialog, setDialog] = useState<{ readonly kind: "create" } | { readonly kind: "remove"; readonly name: string } | null>(null);

  const statusItems = status.data?.items as readonly WorkspaceStatusItem[] | undefined;
  const rows = useMemo(
    () => (state.status === WorkspacesStatus.Ready ? workspaceRows(state.items, statusItems) : []),
    [state, statusItems],
  );

  const items = state.status === WorkspacesStatus.Ready ? state.items : [];
  const cleanable = useMemo(() => cleanableWorkspaces(items, statusItems), [items, statusItems]);
  const cleaning = cleanupState.status === WorkspaceCleanupStatus.Cleaning;

  const cleanMerged = async (targetNames: readonly string[]): Promise<void> => {
    if (cleaning || targetNames.length === 0) return;
    dispatchCleanup({ kind: WorkspaceCleanupEventKind.Start, targetNames });
    const removed: string[] = [];
    let firstError: unknown = null;
    try {
      for (const name of targetNames) {
        try {
          await client.projects.workspaces.remove({ projectId, name });
          removed.push(name);
        } catch (error) {
          if (firstError === null) firstError = error;
        }
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.projects.workspaces(projectId) }),
        queryClient.invalidateQueries({ queryKey: keys.projects.workspaceStatus(projectId) }),
        queryClient.invalidateQueries({ queryKey: keys.projects.workspaceLineage(projectId) }),
      ]);
      if (removed.length > 0) {
        const remainingItems = items.filter((item) => !removed.includes(item.name));
        const preserved = preservedWorkspacesSummary(remainingItems, statusItems);
        notifySuccess(formatCleanMergedReceipt(removed, preserved));
      }
      if (firstError !== null) {
        notifyError(firstError);
      }
    } finally {
      dispatchCleanup({ kind: WorkspaceCleanupEventKind.Finish });
    }
  };

  const external = useMemo(() => externalRows((list.data?.external ?? []) as readonly ExternalWorktreeItem[]), [list.data]);
  const view = workspacesView(rows, external);
  const warning = warningLine((list.data as { readonly warnings?: readonly string[] } | undefined)?.warnings);
  const warningRow = warning === null ? null : (
    <p role="status" aria-label="Worktree list warnings" title={warning} className="px-2 py-1 text-xs text-muted-foreground break-words">
      {warning}
    </p>
  );

  const workspaces = new Map((list.data?.items ?? []).map((item) => [item.name, item]));
  const removing = dialog?.kind === "remove" ? items.find((item) => item.name === dialog.name) : undefined;
  const dialogs = (
    <>
      {dialog?.kind === "create" ? <CreateWorkspaceDialog projectId={projectId} sessionId={sessionId} taken={items.map((item) => item.name)} onClose={() => setDialog(null)} /> : null}
      {removing === undefined ? null : <RemoveWorkspaceDialog projectId={projectId} item={removing} onClose={() => setDialog(null)} />}
    </>
  );
  const header = (
    <div className="flex h-(--chrome-height) shrink-0 items-center justify-end gap-2 overflow-hidden whitespace-nowrap px-2">
      {cleanable.length > 0 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={cleaning}
          className="h-(--chrome-control-height)"
          onClick={() => void cleanMerged(cleanable)}
        >
          {cleaning ? "Cleaning\u2026" : `Clean merged (${cleanable.length})`}
        </Button>
      ) : null}
      <Button type="button" variant="outline" size="sm" className="h-(--chrome-control-height)" onClick={() => setDialog({ kind: "create" })}>
        New workspace
      </Button>
    </div>
  );

  switch (state.status) {
    case WorkspacesStatus.Loading:
      return (
        <div role="status" className="p-3 text-sm text-muted-foreground">
          Loading workspaces
        </div>
      );
    case WorkspacesStatus.Error:
      return (
        <div role="alert" className="flex flex-col items-start gap-2 p-3 text-sm">
          <span>Could not load the workspaces: {state.error.message}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              dispatch({ kind: WorkspacesEventKind.Retry });
              void list.refetch();
            }}
          >
            Retry
          </Button>
        </div>
      );
    case WorkspacesStatus.Ready:
      return (
        <>
          {header}
          <div className="min-h-0 flex-1 overflow-auto">
            {view.kind === "empty" ? (
              <p className="p-3 text-sm text-muted-foreground">No workspaces yet. A workspace is a git worktree with its own branch. An agent works there and does not touch your main checkout.</p>
            ) : (
              <>
                {view.managed.length === 0 ? null : (
                  <ul role="list" aria-label="Workspaces">
                    {view.managed.map((row) => (
                      <Row key={row.name} row={row} workspace={workspaces.get(row.name)} onRemove={(name) => setDialog({ kind: "remove", name })} />
                    ))}
                  </ul>
                )}
              {view.external.length === 0 ? null : (
                <section>
                  <div className="flex h-(--chrome-height) items-center gap-2 overflow-hidden whitespace-nowrap px-2 text-sm">
                    <span className="shrink-0 font-medium">{EXTERNAL_SECTION_LABEL}</span>
                    <span className="min-w-0 truncate text-xs text-muted-foreground">{EXTERNAL_SECTION_HINT}</span>
                  </div>
                  <ul role="list" aria-label={EXTERNAL_SECTION_LABEL}>
                    {view.external.map((row) => (
                      <ExternalItem key={`${row.repo}|${row.path}`} row={row} />
                    ))}
                  </ul>
                </section>
              )}
            </>
            )}
            {warningRow}
            <WorkspaceHistory
              projectId={projectId}
              items={items}
              statusItems={statusItems}
              cleaning={cleaning}
              onCleanNames={(names) => void cleanMerged(names)}
              onRemove={(name) => setDialog({ kind: "remove", name })}
            />
          </div>
          {dialogs}
        </>
      );
  }
}
