import { useQuery } from "@tanstack/react-query";
import { Trash2Icon, Undo2Icon } from "lucide-react";
import { useReducer, useRef, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifyError, notifySuccess } from "../../lib/Toast";
import { Link, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { useDisplayFormat } from "../localization/DisplayFormat";
import { ARCHIVED_STATE } from "../sessions/Edit";
import { listAllSessions } from "../sessions/ListAll";
import { runBulk, useBulkSteps } from "../sessions/Actions";
import { ALL, ArchivedKind, FlowAction, FlowEventType, FlowPhase, IDLE, KIND_LABEL, NO_FILTERS, NO_PROJECT, archivedRows, confirmText, deleteOrder, filterArchived, interactive, projectsOf, reduceFlow, selectedOf } from "./ArchivedSessions";
import type { ArchivedFilters, ArchivedRow, ArchivedSession } from "./ArchivedSessions";
import { CollectionToolbar, FilterGroup } from "./CollectionToolbar";
import { ScrollPages } from "./ScrollPages";
import { DetailDialog } from "../inspect/DetailDialog";
import { ModelText } from "../models/AiIcon";
import { useDetail } from "../inspect/useDetail";

// Settings > Sessions > Archived (docs/APP.md, "Archived sessions"): every archived session (the engine's `closed`) in one list: chats, project sessions and the
// sub-agent sessions the host archived under their lead. Search and filters on top, a row per session (title, kind, project, model, archived on) with Restore
// and Delete, ticks for several at once (a shift-click ticks a range), bulk Restore and Delete, and Delete all archived. Every delete asks first, with the count
// and that it cannot be undone, and goes through `sessions.delete` one session at a time: a failure is listed and the rest still go through. The
// states and the events are `ArchivedSessions.ts` (`reduceFlow`).

const KIND_FILTERS: readonly { readonly value: ArchivedKind | typeof ALL; readonly label: string }[] = [
  { value: ALL, label: "All" },
  { value: ArchivedKind.Chat, label: "Chats" },
  { value: ArchivedKind.ProjectSession, label: "Project sessions" },
  { value: ArchivedKind.SubAgent, label: "Sub-agents" },
];

type ArchivedList = { readonly sessions: readonly ArchivedSession[]; readonly projectOf: readonly (readonly [string, { readonly id: string; readonly name: string }])[] };
export const archivedRowsOf = (list: ArchivedList): ArchivedRow[] => archivedRows(list.sessions, new Map(list.projectOf));

/** Every archived session with the project each belongs to: one list, then one list per project (a session has no project field of its own). */
export function useArchivedRows() {
  const client = useClient();
  return useQuery({
    queryKey: keys.sessions.archived,
    // the key holds what the host listed: the sessions and who owns each; the rows are made from it with `select`
    select: archivedRowsOf,
    queryFn: async (): Promise<ArchivedList> => {
      const sessions: ArchivedSession[] = await listAllSessions(client, { state: ARCHIVED_STATE } as const);
      const projectOf: [string, { id: string; name: string }][] = [];
      try {
        for (const project of (await client.projects.list({})).items) {
          for (const session of await listAllSessions(client, { state: ARCHIVED_STATE, projectId: project.id } as const)) {
            projectOf.push([session.id, { id: project.id, name: project.name }]);
          }
        }
      } catch {
        // a host with no projects (or a token that may not read them): the rows just have none
      }
      return { sessions, projectOf };
    },
  });
}

function RowActions({ row, busy, onRestore, onDelete }: { row: ArchivedRow; busy: boolean; onRestore: () => void; onDelete: () => void }) {
  return (
    <span className="inline-flex items-center gap-2">
      <Button type="button" size="sm" variant="outline" disabled={busy} aria-label={`Restore ${row.title}`} onClick={onRestore}>
        <Undo2Icon />
        Restore
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy} aria-label={`Delete ${row.title}`} onClick={onDelete}>
        <Trash2Icon />
        Delete
      </Button>
    </span>
  );
}

export function ArchivedSessionsTab() {
  const rowsQuery = useArchivedRows();
  const steps = useBulkSteps();
  const display = useDisplayFormat();
  const [filters, setFilters] = useState<ArchivedFilters>(NO_FILTERS);
  const [flow, send] = useReducer(reduceFlow, IDLE);
  const stopped = useRef(false);
  const shiftHeld = useRef(false);
  const detail = useDetail<string>();

  const rows = rowsQuery.data ?? [];
  const shown = filterArchived(rows, filters);
  const shownIds = shown.map((row) => row.id);
  const selected = selectedOf(flow);
  const picked = new Set(selected);
  const allShownPicked = shown.length > 0 && shown.every((row) => picked.has(row.id));
  const titleOf = (id: string): string => rows.find((row) => row.id === id)?.title ?? id;
  const free = interactive(flow);
  const open = rows.find((row) => row.id === detail.shown) ?? null;

  /** Run one action over `ids`, report each result to the machine, then read the lists again and say how it went. */
  const run = async (action: FlowAction, ids: readonly string[]): Promise<void> => {
    stopped.current = false;
    let succeeded = 0;
    let failed = 0;
    await runBulk(
      action === FlowAction.Delete ? deleteOrder(rows, ids) : ids,
      action === FlowAction.Delete ? steps.remove : steps.restore,
      (id, error) => {
        send({ type: FlowEventType.Result, id, error });
        if (error === null) {
          succeeded += 1;
        } else {
          failed += 1;
        }
      },
      () => stopped.current,
    );
    await steps.refresh();
    if (succeeded > 0) {
      notifySuccess(`${succeeded} ${action === FlowAction.Delete ? "deleted" : "restored"}`);
    }
    if (failed > 0) {
      notifyError(new Error(`${failed} could not be ${action === FlowAction.Delete ? "deleted" : "restored"}`));
    }
  };

  const requestRestore = (ids: readonly string[]): void => {
    send({ type: FlowEventType.RequestRestore, ids });
    void run(FlowAction.Restore, ids);
  };
  const confirmDelete = (): void => {
    if (flow.phase === FlowPhase.Confirming) {
      const ids = flow.ids;
      send({ type: FlowEventType.Confirm });
      void run(FlowAction.Delete, ids);
    }
  };

  const projects = projectsOf(rows);
  const working = flow.phase === FlowPhase.Deleting || flow.phase === FlowPhase.Restoring;
  const confirming = flow.phase === FlowPhase.Confirming ? flow : null;
  const text = confirming === null ? null : confirmText(confirming.ids, confirming.ids.length === 1 ? titleOf(confirming.ids[0]!) : null, confirming.all);

  return (
    <section aria-label="Archived sessions" className="flex flex-col">
      <CollectionToolbar
        noun="archived sessions"
        search={filters.search}
        onSearch={(search) => setFilters({ ...filters, search })}
        onRefresh={() => void rowsQuery.refetch()}
        refreshing={rowsQuery.isFetching}
        filters={
          <div className="flex flex-wrap items-center gap-2">
            <FilterGroup label="Kind" options={KIND_FILTERS} value={filters.kind} onChange={(kind) => setFilters({ ...filters, kind })} />
            <NativeSelect aria-label="Project" value={filters.project} onChange={(event) => setFilters({ ...filters, project: event.target.value })}>
              <NativeSelectOption value={ALL}>All projects</NativeSelectOption>
              <NativeSelectOption value={NO_PROJECT}>No project</NativeSelectOption>
              {projects.map((project) => (
                <NativeSelectOption key={project.id} value={project.id}>{project.name}</NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        }
      />
      {rowsQuery.isError ? <ProblemAlert message={messageOf(rowsQuery.error)} /> : null}
      {rowsQuery.isPending ? <Spinner className="size-4" /> : null}
      {working ? (
        <div role="status" aria-label="Progress" className="mb-3 flex items-center gap-3 rounded-md border p-3 text-sm">
          <Spinner className="size-4" />
          <span>{`${flow.phase === FlowPhase.Deleting ? "Deleting" : "Restoring"} ${flow.total - flow.remaining.length} of ${flow.total}`}</span>
          <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={() => { stopped.current = true; send({ type: FlowEventType.Stop }); }}>
            Stop
          </Button>
        </div>
      ) : null}
      {flow.phase === FlowPhase.DoneWithErrors ? (
        <div role="alert" aria-label="Some sessions failed" className="mb-3 flex flex-col gap-2 rounded-md border border-destructive/50 p-3 text-sm">
          <p>{`${flow.succeeded} of ${flow.total} ${flow.action === FlowAction.Delete ? "deleted" : "restored"}; ${flow.failures.length} failed. The rest went through.`}</p>
          <ul className="list-disc pl-5 text-muted-foreground">
            {flow.failures.map((failure) => (
              <li key={failure.id}>{`${titleOf(failure.id)}: ${failure.message}`}</li>
            ))}
          </ul>
          <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => send({ type: FlowEventType.Dismiss })}>
            Dismiss
          </Button>
        </div>
      ) : null}
      {rowsQuery.isSuccess ? (
        <>
          <div className="mb-3 flex min-h-(--chrome-control-height) flex-wrap items-center gap-2" role="toolbar" aria-label="Archived actions">
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {selected.length > 0 ? `${selected.length} selected` : `${shown.length} of ${rows.length} archived`}
            </span>
            {selected.length > 0 ? (
              <>
                <Button type="button" size="sm" variant="outline" disabled={!free} onClick={() => requestRestore(selected)}>
                  <Undo2Icon />
                  Restore selected
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={!free} onClick={() => send({ type: FlowEventType.RequestDelete, ids: deleteOrder(rows, selected) })}>
                  <Trash2Icon />
                  Delete selected
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={!free} onClick={() => send({ type: FlowEventType.Clear })}>
                  Clear selection
                </Button>
              </>
            ) : null}
            <Button type="button" size="sm" variant="ghost" className="ml-auto text-destructive" disabled={!free || rows.length === 0} onClick={() => send({ type: FlowEventType.RequestDelete, ids: deleteOrder(rows, rows.map((row) => row.id)), all: true })}>
              <Trash2Icon />
              Delete all archived
            </Button>
          </div>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No archived sessions. A session you archive from the sidebar, and a sub-agent the host archives after it finishes, is listed here.</p>
          ) : shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">No archived session matches.</p>
          ) : (
            <ScrollPages items={shown} resetKey={`${filters.search}|${filters.kind}|${filters.project}`}>
              {(visible) => (
                <Table aria-label="Archived sessions list">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-8">
                        <Checkbox aria-label="Select all shown" disabled={!free} checked={allShownPicked} indeterminate={!allShownPicked && shown.some((row) => picked.has(row.id))} onCheckedChange={() => send(allShownPicked ? { type: FlowEventType.Clear } : { type: FlowEventType.SelectMany, ids: shownIds })} />
                      </TableHead>
                      <TableHead>Session</TableHead>
                      <TableHead>Project</TableHead>
                      <TableHead>Model</TableHead>
                      <TableHead>Archived</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.map((row) => (
                      <TableRow key={row.id} data-session={row.id} data-kind={row.kind} data-state={picked.has(row.id) ? "selected" : undefined} onActivate={() => detail.show(row.id)}>
                        <TableCell className="align-top" data-no-row-click>
                          <Checkbox
                            aria-label={`Select ${row.title}`}
                            disabled={!free}
                            checked={picked.has(row.id)}
                            onClick={(event) => { shiftHeld.current = event.shiftKey; }}
                            onCheckedChange={() => send(shiftHeld.current ? { type: FlowEventType.Range, id: row.id, order: shownIds } : { type: FlowEventType.Toggle, id: row.id })}
                          />
                        </TableCell>
                        <TableCell className="max-w-80 align-top whitespace-normal">
                          <Link to={pathFor(SESSION_ROUTE, { id: row.id })} className="font-medium hover:underline">{row.title}</Link>
                          <div className="mt-1"><Badge variant="outline">{KIND_LABEL[row.kind]}</Badge></div>
                        </TableCell>
                        <TableCell className="align-top text-muted-foreground">{row.projectName ?? "-"}</TableCell>
                        <TableCell className="align-top text-muted-foreground"><ModelText address={row.model} empty="-" /></TableCell>
                        <TableCell className="align-top text-muted-foreground"><time dateTime={row.archivedAt} title={display.formatTime(row.archivedAt)}>{display.formatShort(row.archivedAt)}</time></TableCell>
                        <TableCell className="text-right align-top">
                          <RowActions row={row} busy={!free} onRestore={() => requestRestore([row.id])} onDelete={() => send({ type: FlowEventType.RequestDelete, ids: [row.id] })} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </ScrollPages>
          )}
        </>
      ) : null}
      <DetailDialog
        open={open !== null}
        onOpenChange={(next) => (next ? undefined : detail.hide())}
        title={open?.title ?? ""}
        badges={open === null ? undefined : <Badge variant="outline">{KIND_LABEL[open.kind]}</Badge>}
        fields={open === null ? [] : [
          { label: "Id", value: open.id, mono: true, copy: true },
          { label: "Kind", value: KIND_LABEL[open.kind] },
          { label: "Title", value: open.title, wide: true },
          { label: "Project", value: open.projectName ?? "No project" },
          { label: "Model", value: open.model ?? "-" },
          { label: "Agent", value: open.agentRef, mono: true },
          { label: "Archived", value: display.formatTime(open.archivedAt) },
          { label: "Parent session", value: open.parentSessionId === null ? "None" : titleOf(open.parentSessionId) },
        ]}
      />
      <AlertDialog open={confirming !== null} onOpenChange={(open) => (open ? undefined : send({ type: FlowEventType.Cancel }))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{text?.title ?? ""}</AlertDialogTitle>
            <AlertDialogDescription>{text?.body ?? ""}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmDelete}>
              {text?.confirm ?? "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
