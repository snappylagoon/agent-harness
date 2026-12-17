import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useEffect, useMemo, useReducer, useState } from "react";

import { Button } from "@/components/ui/button";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { CreateWorkspaceDialog } from "./CreateWorkspaceDialog";
import { RemoveWorkspaceDialog } from "./RemoveWorkspaceDialog";
import { EXTERNAL_SECTION_HINT, EXTERNAL_SECTION_LABEL, externalRows, middleTruncate, warningLine, workspaceRows, workspacesView } from "./WorkspaceRows";
import type { ExternalRow, ExternalWorktreeItem, WorkspaceListItem, WorkspaceRepoRow, WorkspaceRow, WorkspaceStatusItem } from "./WorkspaceRows";
import { WorkspacesEventKind, WorkspacesStatus, initialWorkspaces, reduceWorkspaces } from "./WorkspacesState";

// The Workspaces tab of the right sidebar (docs/APP.md, "Right sidebar"): the task folders of the open project, with the New and Remove dialogs. The lists come from
// `projects.workspaces.list` and `projects.workspaces.status` through two queries under the `projects` root, so the bus invalidation
// (`TaskFolderCreated`, `Changed`, `Removed`) refreshes them: this tab has no subscription and no timer. `WorkspacesState` (one reducer) holds the
// load state; this component feeds it the result of the list query and draws it.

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

function Row({ row, onRemove }: { readonly row: WorkspaceRow; readonly onRemove: (name: string) => void }) {
  return (
    <li role="listitem" data-phase={row.phase} className="flex h-(--chrome-height) min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap px-2 text-sm">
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

export function WorkspacesTab({ projectId }: { readonly projectId: string }) {
  const client = useClient();
  const [state, dispatch] = useReducer(reduceWorkspaces<WorkspaceListItem>, undefined, initialWorkspaces<WorkspaceListItem>);
  const list = useQuery({ queryKey: keys.projects.workspaces(projectId), queryFn: () => client.projects.workspaces.list({ projectId }), retry: false });
  const status = useQuery({ queryKey: keys.projects.workspaceStatus(projectId), queryFn: () => client.projects.workspaces.status({ projectId }), retry: false });

  // Each answer of the list query (the first, a refresh, a retry) becomes two events: a new request id, then the answer for it. React may batch a fast
  // fetch into one render, so the view does not wait to see the fetch itself.
  useEffect(() => {
    const requestId = state.requestId + 1;
    if (list.status === "success") {
      dispatch({ kind: WorkspacesEventKind.Refresh });
      dispatch({ kind: WorkspacesEventKind.Loaded, requestId, items: list.data.items as readonly WorkspaceListItem[] });
    } else if (list.status === "error") {
      dispatch({ kind: WorkspacesEventKind.Refresh });
      dispatch({ kind: WorkspacesEventKind.Failed, requestId, error: { code: "list_failed", message: messageOf(list.error) } });
    }
    // The state is read for its request id only; the answer, not the state, triggers the events.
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
  const removing = dialog?.kind === "remove" ? items.find((item) => item.name === dialog.name) : undefined;
  const dialogs = (
    <>
      {dialog?.kind === "create" ? <CreateWorkspaceDialog projectId={projectId} taken={items.map((item) => item.name)} onClose={() => setDialog(null)} /> : null}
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
          {view.kind === "empty" ? (
            <p className="p-3 text-sm text-muted-foreground">No workspaces yet. A workspace is a git worktree with its own branch. An agent works there and does not touch your main checkout.</p>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto">
              {view.managed.length === 0 ? null : (
                <ul role="list" aria-label="Workspaces">
                  {view.managed.map((row) => (
                    <Row key={row.name} row={row} onRemove={(name) => setDialog({ kind: "remove", name })} />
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
              {warningRow}
            </div>
          )}
          {view.kind === "empty" ? warningRow : null}
          {dialogs}
        </>
      );
  }
}
