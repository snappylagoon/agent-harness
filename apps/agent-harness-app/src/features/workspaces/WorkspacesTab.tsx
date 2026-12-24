import { useQuery } from "@tanstack/react-query";
import { LineageKind } from "@agent-harness/protocol";
import { FolderOpenIcon, GitForkIcon, Trash2 } from "lucide-react";
import { useEffect, useMemo, useReducer, useState } from "react";

import { Button } from "@/components/ui/button";
import { Tip } from "../sidebar/Tip";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { formatTime } from "../../lib/Format";
import { native } from "../../native/Native";
import { Link, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { useProjectWorkspaceList, type ProjectWorkspaceList } from "./ProjectCheckouts";
import { CreateWorkspaceDialog } from "./CreateWorkspaceDialog";
import { RemoveWorkspaceDialog } from "./RemoveWorkspaceDialog";
import { EXTERNAL_SECTION_HINT, EXTERNAL_SECTION_LABEL, externalRows, middleTruncate, warningLine, workspaceRows, workspacesView } from "./WorkspaceRows";
import type { ExternalRow, ExternalWorktreeItem, WorkspaceListItem, WorkspaceRepoRow, WorkspaceRow, WorkspaceStatusItem } from "./WorkspaceRows";
import { WorkspacesEventKind, WorkspacesStatus, initialWorkspaces, reduceWorkspaces } from "./WorkspacesState";


const BADGE = "shrink-0 rounded-sm border px-1 text-xs leading-4 text-muted-foreground";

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

function WorkspaceHistory({ projectId }: { readonly projectId: string }) {
  const client = useClient();
  const [open, setOpen] = useState(false);
  const history = useQuery({ queryKey: keys.projects.workspaceLineage(projectId), queryFn: () => client.projects.workspaces.lineage({ projectId }), enabled: open, retry: false });
  const entries = history.data?.items ?? [];
  return (
    <details className="border-t px-2 py-2 text-xs" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-medium">Workspace history</summary>
      {history.isFetching ? <p role="status" className="pt-2 text-muted-foreground">Loading workspace history</p> : null}
      {history.isError ? <p role="alert" className="pt-2 text-muted-foreground">Could not load workspace history. <button type="button" className="underline" onClick={() => void history.refetch()}>Retry</button></p> : null}
      {history.isSuccess && history.data.items.length === 0 ? <p className="pt-2 text-muted-foreground">No workspace creation records.</p> : null}
      {open && entries.length > 0 ? <ul className="mt-1 flex flex-col gap-2">
        {[...entries].reverse().map((entry) => (
          <li key={entry.id} className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate font-medium" title={entry.child.id}>{entry.child.id.slice(projectId.length + 1)}</span>
            <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
              <span className="min-w-0 flex-1 truncate">
                {entry.parent.kind === LineageKind.Session
                  ? <Link to={pathFor(SESSION_ROUTE, { id: entry.parent.id })} className="underline" title={entry.parent.id}>Originating session</Link>
                  : entry.parent.kind === LineageKind.Project ? "Project" : <span title={entry.parent.id}>{entry.parent.id.slice(projectId.length + 1)}</span>}
              </span>
              <time dateTime={entry.createdAt}>{formatTime(entry.createdAt)}</time>
            </span>
            {(entry.checkouts ?? []).map((checkout) => (
              <span key={checkout.path} className="flex min-w-0 items-center gap-1 text-muted-foreground" title={checkout.path}>
                <GitForkIcon aria-hidden className="size-3 shrink-0" />
                <span className="truncate">{checkout.repo} · {checkout.branch ?? "Detached HEAD"}</span>
                {checkout.branchCreated ? <span className={BADGE}>new branch</span> : null}
              </span>
            ))}
          </li>
        ))}
      </ul> : null}
    </details>
  );
}

export function WorkspacesTab({ projectId, sessionId }: { readonly projectId: string; readonly sessionId?: string }) {
  const client = useClient();
  const [state, dispatch] = useReducer(reduceWorkspaces<WorkspaceListItem>, undefined, initialWorkspaces<WorkspaceListItem>);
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

  const rows = useMemo(
    () => (state.status === WorkspacesStatus.Ready ? workspaceRows(state.items, status.data?.items as readonly WorkspaceStatusItem[] | undefined) : []),
    [state, status.data],
  );

  const external = useMemo(() => externalRows((list.data?.external ?? []) as readonly ExternalWorktreeItem[]), [list.data]);
  const view = workspacesView(rows, external);
  const warning = warningLine((list.data as { readonly warnings?: readonly string[] } | undefined)?.warnings);
  const warningRow = warning === null ? null : (
    <p role="status" aria-label="Worktree list warnings" title={warning} className="px-2 py-1 text-xs text-muted-foreground break-words">
      {warning}
    </p>
  );

  const items = state.status === WorkspacesStatus.Ready ? state.items : [];
  const workspaces = new Map((list.data?.items ?? []).map((item) => [item.name, item]));
  const removing = dialog?.kind === "remove" ? items.find((item) => item.name === dialog.name) : undefined;
  const dialogs = (
    <>
      {dialog?.kind === "create" ? <CreateWorkspaceDialog projectId={projectId} sessionId={sessionId} taken={items.map((item) => item.name)} onClose={() => setDialog(null)} /> : null}
      {removing === undefined ? null : <RemoveWorkspaceDialog projectId={projectId} item={removing} onClose={() => setDialog(null)} />}
    </>
  );
  const header = (
    <div className="flex h-(--chrome-height) shrink-0 items-center justify-end overflow-hidden whitespace-nowrap px-2">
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
            <WorkspaceHistory projectId={projectId} />
          </div>
          {dialogs}
        </>
      );
  }
}
