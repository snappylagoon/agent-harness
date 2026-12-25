import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpIcon, ArrowUpDownIcon, FolderPlusIcon } from "lucide-react";
import { useEffect, useReducer } from "react";
import type { ReactNode } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { ProjectSpinner } from "../activity/Spinners";
import { useActiveProjects } from "../activity/useActivity";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { formatRelative, formatTime } from "../../lib/Format";
import { messageOf } from "../../lib/Errors";
import { notifySuccess } from "../../lib/Toast";
import { Link, navigate } from "../../router/Router";
import { LayoutScopeKind } from "../layout/Constants";
import { workspacePath } from "../navigation/Routes";
import { writeView } from "../settings/Collection";
import { CollectionToolbar, FilterGroup } from "../settings/CollectionToolbar";
import { ManagementPage } from "../settings/ManagementPage";
import { KIND_LABEL, NO_PROJECT_STORE, projectsNotConfigured } from "../settings/Projects";
import { AddProjectForm } from "../settings/ProjectsTab";
import { CollectionCard, CollectionGrid } from "../settings/CollectionGrid";
import { ScrollPages } from "../settings/ScrollPages";
import { NewProjectDialog } from "../sidebar/NewProjectDialog";
import { ProjectSettingsDialog } from "../sidebar/ProjectSettingsDialog";
import { DialogKind, EventKind, FILTER_OPTIONS, ListRead, PROJECTS_VIEW_KEY, PageStateKind, SortKey, ariaSortOf, initialState, pageStateOf, reduce, rowsOf, visibleRows } from "./ProjectsView";
import type { ProjectRow, ProjectsViewEvent, Sort } from "./ProjectsView";


const ABOUT = "Every project you can open: its folders, its chats and when it was last used. Open one, change its settings, or remove it.";
const NOUN = "projects";

type Act = { readonly open: (row: ProjectRow) => void; readonly settings: (row: ProjectRow) => void; readonly remove: (row: ProjectRow) => void; readonly busy: string | null };

const pathOf = (row: ProjectRow): string => workspacePath({ kind: LayoutScopeKind.Project, id: row.project.id });

function KindBadge({ row }: { row: ProjectRow }) {
  return <Badge variant={row.project.kind === "coding" ? "secondary" : "outline"}>{KIND_LABEL[row.project.kind]}</Badge>;
}

function Folders({ row }: { row: ProjectRow }) {
  const repos = row.summary?.repos;
  if (repos === undefined) return <span className="text-muted-foreground">–</span>;
  if (repos.length === 0) return <span className="text-muted-foreground">No folder</span>;
  return (
    <span className="flex min-w-0 items-center gap-2" title={repos.map((repo) => repo.path).join("\n")}>
      <Badge variant="outline">{repos.length}</Badge>
      <code className="min-w-0 truncate font-mono text-xs">{repos[0]?.path}</code>
    </span>
  );
}

function Sessions({ row }: { row: ProjectRow }) {
  const summary = row.summary;
  if (summary === undefined) return <span className="text-muted-foreground">–</span>;
  return (
    <span>
      {summary.sessionCount}
      {summary.openSessionCount > 0 ? <span className="text-muted-foreground"> ({summary.openSessionCount} open)</span> : null}
    </span>
  );
}

function LastActive({ row }: { row: ProjectRow }) {
  const at = row.summary?.lastActiveAt;
  if (at === undefined) return <span className="text-muted-foreground">–</span>;
  if (at === null) return <span className="text-muted-foreground">No chat yet</span>;
  return <time dateTime={at} title={formatTime(at)}>{formatRelative(at)}</time>;
}

function Actions({ row, act }: { row: ProjectRow; act: Act }) {
  const name = row.project.name;
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      <Button type="button" size="sm" variant="outline" aria-label={`Open ${name}`} onClick={() => act.open(row)}>
        Open
      </Button>
      <Button type="button" size="sm" variant="ghost" aria-label={`Settings of ${name}`} onClick={() => act.settings(row)}>
        Settings
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={act.busy === row.project.id} aria-label={`Remove ${name}`} onClick={() => act.remove(row)}>
        Remove
      </Button>
    </span>
  );
}

function SortHead({ label, sortKey, sort, dispatch, className }: { label: string; sortKey: SortKey; sort: Sort; dispatch: (event: ProjectsViewEvent) => void; className?: string }) {
  const current = ariaSortOf(sort, sortKey);
  const Icon = current === "ascending" ? ArrowUpIcon : current === "descending" ? ArrowDownIcon : ArrowUpDownIcon;
  return (
    <TableHead aria-sort={current} className={className}>
      <Button type="button" variant="ghost" size="sm" className="-ml-2" onClick={() => dispatch({ kind: EventKind.SetSort, key: sortKey })}>
        {label}
        <Icon aria-hidden="true" data-icon="inline-end" />
      </Button>
    </TableHead>
  );
}

function ProjectsTable({ rows, act, sort, dispatch }: { rows: readonly ProjectRow[]; act: Act; sort: Sort; dispatch: (event: ProjectsViewEvent) => void }) {
  const active = useActiveProjects();
  return (
    <Table aria-label="Projects list">
      <TableHeader>
        <TableRow>
          <SortHead label="Project" sortKey={SortKey.Name} sort={sort} dispatch={dispatch} />
          <SortHead label="Folders" sortKey={SortKey.Folders} sort={sort} dispatch={dispatch} />
          <SortHead label="Sessions" sortKey={SortKey.Sessions} sort={sort} dispatch={dispatch} />
          <SortHead label="Last active" sortKey={SortKey.LastActive} sort={sort} dispatch={dispatch} />
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.project.id} data-project={row.project.name} data-kind={row.project.kind} onActivate={() => act.settings(row)}>
            <TableCell className="align-top">
              <span className="flex items-center gap-2">
                <Link to={pathOf(row)} className="text-sm font-medium hover:underline">{row.project.name}</Link>
                {active.has(row.project.id) ? <ProjectSpinner /> : null}
                <KindBadge row={row} />
              </span>
            </TableCell>
            <TableCell className="max-w-72 align-top" data-cell="folders"><Folders row={row} /></TableCell>
            <TableCell className="align-top" data-cell="sessions"><Sessions row={row} /></TableCell>
            <TableCell className="align-top whitespace-nowrap" data-cell="last-active"><LastActive row={row} /></TableCell>
            <TableCell className="text-right align-top"><Actions row={row} act={act} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ProjectsGrid({ rows, act }: { rows: readonly ProjectRow[]; act: Act }) {
  const active = useActiveProjects();
  return (
    <CollectionGrid aria-label="Projects grid">
      {rows.map((row) => (
        <CollectionCard key={row.project.id} data-project={row.project.name} data-kind={row.project.kind} onActivate={() => act.settings(row)}>
          <span className="flex items-center gap-2">
            <Link to={pathOf(row)} className="min-w-0 truncate text-sm font-medium hover:underline">{row.project.name}</Link>
            {active.has(row.project.id) ? <ProjectSpinner /> : null}
            <KindBadge row={row} />
          </span>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Folders</dt>
            <dd className="min-w-0"><Folders row={row} /></dd>
            <dt className="text-muted-foreground">Sessions</dt>
            <dd><Sessions row={row} /></dd>
            <dt className="text-muted-foreground">Last active</dt>
            <dd><LastActive row={row} /></dd>
          </dl>
          <div className="mt-auto pt-1"><Actions row={row} act={act} /></div>
        </CollectionCard>
      ))}
    </CollectionGrid>
  );
}

function Notice({ children, role }: { children: ReactNode; role?: "status" }) {
  return <p role={role} className="text-sm text-muted-foreground">{children}</p>;
}

export function ProjectsPage() {
  const client = useClient();
  const queries = useQueryClient();
  const [state, dispatch] = useReducer(reduce, undefined, () => initialState());
  const list = useQuery({ queryKey: keys.projects.list, queryFn: async () => (await client.projects.list({})).items, retry: false });
  const summaries = useQuery({ queryKey: keys.projects.summaries, queryFn: async () => (await client.projects.summaries({})).items, retry: false });
  const refresh = (): Promise<void> => queries.invalidateQueries({ queryKey: keys.projects.all });
  const remove = useMutation({
    mutationFn: (row: ProjectRow) => client.projects.remove({ projectId: row.project.id }),
    onSuccess: (_done, row) => notifySuccess(`Removed the project ${row.project.name}`),
    onSettled: () => void refresh(),
  });
  useEffect(() => writeView(PROJECTS_VIEW_KEY, state.view), [state.view]);
  const projects = list.data;
  useEffect(() => {
    if (projects !== undefined) dispatch({ kind: EventKind.ProjectsRead, ids: projects.map((project) => project.id) });
  }, [projects]);

  const unavailable = list.isError && projectsNotConfigured(list.error);
  const all = rowsOf(projects ?? [], summaries.data);
  const shown = visibleRows(all, state, Date.now());
  const read = list.isPending ? ListRead.Pending : list.isError ? (unavailable ? ListRead.NotConfigured : ListRead.Failed) : ListRead.Done;
  const page = pageStateOf(read, all.length, shown.length);
  const open = (row: ProjectRow): void => navigate(pathOf(row));
  const act: Act = {
    open,
    settings: (row) => dispatch({ kind: EventKind.OpenDialog, dialog: { kind: DialogKind.Settings, projectId: row.project.id } }),
    remove: (row) => dispatch({ kind: EventKind.OpenDialog, dialog: { kind: DialogKind.Remove, projectId: row.project.id } }),
    busy: remove.isPending ? (remove.variables?.project.id ?? null) : null,
  };
  const dialog = state.dialog;
  const removing = dialog.kind === DialogKind.Remove ? all.find((row) => row.project.id === dialog.projectId) : undefined;
  const close = (): void => dispatch({ kind: EventKind.CloseDialog });

  return (
    <ManagementPage title="Projects" about={ABOUT} headingId="projects-title">
      <section aria-label="Projects" aria-labelledby={undefined}>
        <CollectionToolbar
          noun={NOUN}
          search={state.search}
          onSearch={(search) => dispatch({ kind: EventKind.SetSearch, search })}
          view={state.view}
          onView={(view) => dispatch({ kind: EventKind.SetView, view })}
          newLabel="New project"
          onNew={() => dispatch({ kind: EventKind.OpenDialog, dialog: { kind: DialogKind.Create } })}
          newDisabled={unavailable}
          newHint="This engine keeps no projects"
          onRefresh={() => void refresh()}
          refreshing={list.isFetching || summaries.isFetching}
          extra={
            <Button type="button" variant="outline" disabled={unavailable} onClick={() => dispatch({ kind: EventKind.OpenDialog, dialog: { kind: DialogKind.Add } })}>
              <FolderPlusIcon aria-hidden="true" data-icon="inline-start" />
              Add existing folder
            </Button>
          }
          filters={<FilterGroup label="Show" options={FILTER_OPTIONS} value={state.filter} onChange={(filter) => dispatch({ kind: EventKind.SetFilter, filter })} />}
        />
        {page === PageStateKind.Unavailable ? <ProblemAlert title="Projects are not set up" message={NO_PROJECT_STORE} /> : null}
        {page === PageStateKind.Failed ? <ProblemAlert message={messageOf(list.error)} /> : null}
        {remove.isError ? <ProblemAlert message={messageOf(remove.error)} /> : null}
        {summaries.isError && list.isSuccess ? <div className="mb-3"><ProblemAlert title="Counts are not available" message={messageOf(summaries.error)} /></div> : null}
        {page === PageStateKind.Loading ? <Spinner className="size-4" aria-label="Loading projects" /> : null}
        {page === PageStateKind.Empty ? <Notice>No project yet. A project keeps one or many folders together. Use New project to make one, or Add existing folder.</Notice> : null}
        {page === PageStateKind.NoMatch ? <Notice role="status">No project matches{state.search.trim() === "" ? " this filter" : ` “${state.search.trim()}”`}.</Notice> : null}
        {page === PageStateKind.Ready ? (
          <ScrollPages items={shown} resetKey={`${state.search}\n${state.filter}\n${state.sort.key}\n${state.sort.direction}`}>
            {(visible) => (state.view === "list" ? <ProjectsTable rows={visible} act={act} sort={state.sort} dispatch={dispatch} /> : <ProjectsGrid rows={visible} act={act} />)}
          </ScrollPages>
        ) : null}
      </section>
      <NewProjectDialog open={dialog.kind === DialogKind.Create} onOpenChange={(opened) => (opened ? undefined : close())} />
      <Dialog open={dialog.kind === DialogKind.Add} onOpenChange={(opened) => (opened ? undefined : close())}>
        <DialogContent scrollable className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add an existing folder</DialogTitle>
            <DialogDescription>The project is named after the folder, which is linked as its first repo and stays where it is.</DialogDescription>
          </DialogHeader>
          <AddProjectForm onAdded={close} />
        </DialogContent>
      </Dialog>
      <ProjectSettingsDialog projectId={dialog.kind === DialogKind.Settings ? dialog.projectId : null} onClose={close} />
      <AlertDialog open={removing !== undefined} onOpenChange={(opened) => (opened ? undefined : close())}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.project.name}?</AlertDialogTitle>
            <AlertDialogDescription>The project and the folder the engine made for it are removed. The folders it links stay where they are.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => (removing === undefined ? undefined : remove.mutate(removing))}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ManagementPage>
  );
}
