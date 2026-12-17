import { useMemo, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { ChromeSwitch } from "@/components/ChromeSwitch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

import { messageOf } from "../../lib/Errors";
import { formatRelative } from "../../lib/Format";
import { CollectionToolbar, FilterGroup } from "../settings/CollectionToolbar";
import { BOARD_COLUMNS, TASKS_VIEWS, assigneeLabel, assigneesOf, canMove, filterIssues, groupIssues, isSetAside, parseAssignee, readTasksView, stateLabel, targetsOf, workerOf, writeTasksView } from "./Board";
import type { BoardColumn, BoardIssue, BoardScope, IssueStateId, TasksView } from "./Board";
import { IssueDialog } from "./IssueDialog";
import { useCreateIssue, useIssues, useMoveIssue } from "./useBoard";

export type { BoardScope } from "./Board";

// The board (docs/specs/PROJECT_WORKSPACE_PLAN.md, 3.5): four columns of cards, for one chat or a whole project. A card moves by its "Move to"
// menu (the accessible path) or by dragging it onto a column. Done holds the completed issues; those closed as not planned or as a duplicate
// are behind the "Show not planned" switch, off by default. Issue text is untrusted: it is shown as plain text.

const ALL = "";
const PLAIN = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

function CreateDialog({ open, onClose, scope, assignees }: { open: boolean; onClose: () => void; scope: BoardScope; assignees: { ref: string; label: string }[] }) {
  const create = useCreateIssue(scope);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [assignee, setAssignee] = useState(ALL);
  const submit = () =>
    create.mutate(
      { title: title.trim(), ...(body.trim() === "" ? {} : { body }), ...(parseAssignee(assignee) === null ? {} : { assignee: parseAssignee(assignee) as NonNullable<ReturnType<typeof parseAssignee>> }) },
      { onSuccess: () => { setTitle(""); setBody(""); setAssignee(ALL); onClose(); } },
    );
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New task</DialogTitle>
          <DialogDescription>It starts in Open.</DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (title.trim() !== "") { submit(); } }}>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Title
            <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} required />
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Description
            <Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={4} className="font-normal" />
          </label>
          {assignees.length === 0 ? null : (
            <label className="flex flex-col gap-1 text-sm font-medium">
              Assignee
              <NativeSelect value={assignee} onChange={(event) => setAssignee(event.target.value)}>
                <option value={ALL}>Nobody</option>
                {assignees.map((one) => (
                  <option key={one.ref} value={one.ref}>{one.label}</option>
                ))}
              </NativeSelect>
            </label>
          )}
          {create.isError ? <p role="alert" className="text-sm text-destructive">{messageOf(create.error)}</p> : null}
          <DialogFooter>
            <Button type="submit" disabled={title.trim() === "" || create.isPending}>Create task</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Card({ issue, onOpen, onMove, onDragStart, readOnly }: { issue: BoardIssue; onOpen: () => void; onMove: (to: BoardColumn) => void; onDragStart: () => void; readOnly: boolean }) {
  const owner = assigneeLabel(issue);
  const worker = workerOf(issue);
  const showWorker = worker !== null && worker !== owner;
  return (
    <li
      data-slot="board-card"
      data-issue={issue.id}
      draggable={!readOnly}
      onDragStart={readOnly ? undefined : (event) => { event.dataTransfer.setData("text/plain", issue.id); event.dataTransfer.effectAllowed = "move"; onDragStart(); }}
      className="flex flex-col gap-1.5 rounded-lg border bg-card p-2 text-sm text-card-foreground"
    >
      <button type="button" onClick={onOpen} className="flex flex-col gap-1 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        <span className="text-xs text-muted-foreground">#{issue.number}</span>
        <span className="font-medium" style={PLAIN}>{issue.title}</span>
      </button>
      {owner === "" && !showWorker && issue.labels.length === 0 && !isSetAside(issue) ? null : (
        <div className="flex flex-wrap items-center gap-1">
          {owner === "" ? null : <span className="text-xs text-muted-foreground">{owner}</span>}
          {showWorker ? <span className="text-xs text-muted-foreground">{worker}</span> : null}
          {isSetAside(issue) ? <Badge variant="outline">{(issue.closeReason ?? "").replace("_", " ")}</Badge> : null}
          {issue.labels.map((label) => (
            <Badge key={label} variant="secondary">{label}</Badge>
          ))}
        </div>
      )}
      {readOnly ? null : <MoveSelect issue={issue} onMove={onMove} />}
    </li>
  );
}

function MoveSelect({ issue, onMove }: { issue: BoardIssue; onMove: (to: BoardColumn) => void }) {
  const targets = targetsOf(issue);
  return targets.length === 0 ? null : (
    <NativeSelect size="sm" aria-label={`Move #${issue.number} to`} value="" onChange={(event) => (event.target.value === "" ? undefined : onMove(event.target.value as BoardColumn))}>
      <option value="">Move to…</option>
      {targets.map((target) => (
        <option key={target.id} value={target.id}>{target.label}</option>
      ))}
    </NativeSelect>
  );
}

/** The list view: one row per task, like the settings tables. The title opens the task; the last column moves it. */
function TaskList({ issues, onOpen, onMove, readOnly }: { issues: readonly BoardIssue[]; onOpen: (issue: BoardIssue) => void; onMove: (issue: BoardIssue, to: BoardColumn) => void; readOnly: boolean }) {
  if (issues.length === 0) {
    return <p className="text-sm text-muted-foreground">No tasks</p>;
  }
  return (
    <Table aria-label="Tasks list">
      <TableHeader>
        <TableRow>
          <TableHead>#</TableHead>
          <TableHead>Title</TableHead>
          <TableHead>State</TableHead>
          <TableHead>Assignee</TableHead>
          <TableHead>Labels</TableHead>
          <TableHead>Updated</TableHead>
          {readOnly ? null : <TableHead>Move</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {issues.map((issue) => (
          <TableRow key={issue.id} data-slot="task-row" data-issue={issue.id}>
            <TableCell className="align-top text-muted-foreground">#{issue.number}</TableCell>
            <TableCell className="max-w-96 align-top whitespace-normal">
              <button type="button" onClick={() => onOpen(issue)} className="rounded-md text-left font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50" style={PLAIN}>{issue.title}</button>
            </TableCell>
            <TableCell className="align-top">
              <span className="flex flex-wrap gap-1">
                <Badge variant="outline" data-slot="task-state">{stateLabel(issue)}</Badge>
                {isSetAside(issue) ? <Badge variant="outline">{(issue.closeReason ?? "").replace("_", " ")}</Badge> : null}
              </span>
            </TableCell>
            <TableCell className="align-top text-muted-foreground">{assigneeLabel(issue)}</TableCell>
            <TableCell className="align-top whitespace-normal">
              <span className="flex flex-wrap gap-1">{issue.labels.map((label) => <Badge key={label} variant="secondary">{label}</Badge>)}</span>
            </TableCell>
            <TableCell className="align-top text-muted-foreground">{formatRelative(issue.updatedAt)}</TableCell>
            {readOnly ? null : <TableCell className="align-top"><MoveSelect issue={issue} onMove={(to) => onMove(issue, to)} /></TableCell>}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const everything = (issues: BoardIssue[]): BoardIssue[] => issues;

/** `readOnly`: no Move menu, no drag, no New task (a view of another agent's tasks). `select`: which of the scope's issues this board shows (keep it stable, e.g. `useCallback`). */
export function BoardView({ scope, title, showTitle = false, readOnly = false, select = everything }: { scope: BoardScope; title: string; showTitle?: boolean; readOnly?: boolean; select?: (issues: BoardIssue[]) => BoardIssue[] }) {
  const issues = useIssues(scope);
  const move = useMoveIssue();
  const [search, setSearch] = useState("");
  const [state, setState] = useState<IssueStateId | typeof ALL>(ALL);
  const [assignee, setAssignee] = useState(ALL);
  const [showSetAside, setShowSetAside] = useState(false);
  const [view, setView] = useState<TasksView>(() => readTasksView());
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [dragged, setDragged] = useState<BoardIssue | null>(null);
  const all = useMemo(() => select(issues.data ?? []), [issues.data, select]);
  const assignees = useMemo(() => assigneesOf(all), [all]);
  const groups = useMemo(() => groupIssues(filterIssues(all, { state: state === ALL ? null : state, assignee: assignee === ALL ? null : assignee, query: search }), showSetAside), [all, search, state, assignee, showSetAside]);
  const flat = useMemo(() => Object.values(groups).flat().sort((a, b) => b.number - a.number), [groups]);
  const open = all.find((issue) => issue.id === openId) ?? null;
  const moveTo = (issue: BoardIssue, to: BoardColumn) => move.mutate({ issue, to });
  return (
    <div data-slot="board" className={view === "list" ? "flex min-h-0 flex-1 flex-col gap-3 overflow-auto" : "flex min-h-0 flex-1 flex-col gap-3 overflow-hidden"}>
      {showTitle ? <h2 className="text-base font-semibold">{title}</h2> : null}
      <CollectionToolbar
        noun="tasks"
        search={search}
        onSearch={setSearch}
        view={view}
        onView={(next) => { setView(next); writeTasksView(next); }}
        views={TASKS_VIEWS}
        {...(readOnly ? {} : { newLabel: "New task", onNew: () => setCreating(true) })}
        onRefresh={() => void issues.refetch()}
        refreshing={issues.isFetching}
        filters={
          <>
            <FilterGroup<IssueStateId | typeof ALL>
              label="Filter by state"
              value={state}
              onChange={setState}
              options={[{ value: ALL, label: "All states" }, ...BOARD_COLUMNS.map((column) => ({ value: column.id, label: column.label }))]}
            />
            <NativeSelect size="sm" aria-label="Filter by assignee" value={assignee} onChange={(event) => setAssignee(event.target.value)}>
              <option value={ALL}>All assignees</option>
              {assignees.map((one) => (
                <option key={one.ref} value={one.ref}>{one.label}</option>
              ))}
            </NativeSelect>
            <label className="flex items-center gap-1.5 text-sm">
              <ChromeSwitch checked={showSetAside} onCheckedChange={setShowSetAside} aria-label="Show not planned" />
              Show not planned
            </label>
          </>
        }
      />
      {issues.isError ? (
        <div className="flex items-center gap-2">
          <ProblemAlert message={messageOf(issues.error)} title="The tasks could not be read" />
          <Button type="button" size="sm" variant="outline" onClick={() => void issues.refetch()}>Retry</Button>
        </div>
      ) : null}
      {view === "list" ? (
        issues.isPending ? <Skeleton className="h-40" aria-busy="true" /> : <TaskList issues={flat} onOpen={(issue) => setOpenId(issue.id)} onMove={moveTo} readOnly={readOnly} />
      ) : issues.isPending ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-busy="true">
          {BOARD_COLUMNS.map((column) => (
            <Skeleton key={column.id} className="h-40" />
          ))}
        </div>
      ) : (
        <div
          role="group"
          aria-label="Board columns"
          tabIndex={0}
          data-slot="board-columns"
          className="flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {BOARD_COLUMNS.map((column) => (
            <section
              key={column.id}
              aria-label={column.label}
              data-column={column.id}
              className="flex min-h-0 w-[85%] shrink-0 snap-start flex-col gap-2 rounded-xl bg-muted/40 p-2 sm:w-72 sm:max-w-80"
              onDragOver={(event) => { if (!readOnly && dragged !== null && canMove(dragged, column.id)) { event.preventDefault(); } }}
              onDrop={(event) => { event.preventDefault(); if (!readOnly && dragged !== null && canMove(dragged, column.id)) { moveTo(dragged, column.id); } setDragged(null); }}
            >
              <h3 className="flex shrink-0 items-center justify-between text-sm font-medium">
                {column.label}
                <span className="text-xs text-muted-foreground">{groups[column.id].length}</span>
              </h3>
              <div data-slot="board-cards" className="flex min-h-24 min-w-0 flex-1 flex-col gap-2 overflow-y-auto">
                {groups[column.id].length === 0 ? <p className="text-xs text-muted-foreground">No tasks</p> : null}
                <ul className="flex flex-col gap-2">
                  {groups[column.id].map((issue) => (
                    <Card key={issue.id} issue={issue} onOpen={() => setOpenId(issue.id)} onMove={(to) => moveTo(issue, to)} onDragStart={() => setDragged(issue)} readOnly={readOnly} />
                  ))}
                </ul>
              </div>
            </section>
          ))}
        </div>
      )}
      <CreateDialog open={creating} onClose={() => setCreating(false)} scope={scope} assignees={assignees} />
      <IssueDialog issue={open} onClose={() => setOpenId(null)} onMove={moveTo} readOnly={readOnly} />
    </div>
  );
}
