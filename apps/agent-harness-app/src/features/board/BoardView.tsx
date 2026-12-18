import { useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";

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
import { BOARD_COLUMNS, ISSUE_STATE, TASKS_VIEWS, assigneeLabel, assigneesOf, filterIssues, groupIssues, isSetAside, parseAssignee, readTasksView, stateLabel, targetsOf, writeTasksView } from "./Board";
import type { BoardColumn, BoardIssue, BoardScope, IssueStateId, TasksView } from "./Board";
import { DragPhase, applyMove, positionPlan } from "./BoardDrag";
import { CARD_SURFACE, CardFace, ColumnHeader, DropPlaceholder, NewTaskRow } from "./BoardParts";
import { FadeScroll } from "@/components/ui/fade-scroll";
import { BOARD_THIN_SCROLLBAR } from "./BoardScroll";
import { IssueDialog } from "./IssueDialog";
import { useBoardDrag } from "./useBoardDrag";
import { useCreateIssue, useIssues, useMoveIssue } from "./useBoard";

export type { BoardScope } from "./Board";

// The board (docs/specs/PROJECT_WORKSPACE_PLAN.md, 3.5): four columns of cards, for one chat or a whole project. A card moves by its "Move to"
// menu (the accessible path) or by dragging it (pointer): the card is lifted, a slot opens where it would land and the cards below move down, the column under it is lit,
// Escape or a drop outside puts it back. A drop sends the state and the `position` (the order in a column is kept by the host). Done holds the completed issues; those closed as not planned or as a duplicate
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

function Card({ issue, onOpen, onMove, onPress, hidden, readOnly }: { issue: BoardIssue; onOpen: () => void; onMove: (to: BoardColumn) => void; onPress: (event: ReactPointerEvent<HTMLElement>) => void; hidden: boolean; readOnly: boolean }) {
  return (
    <li data-slot="board-card" data-issue={issue.id} onPointerDown={readOnly ? undefined : onPress} className={`${CARD_SURFACE} relative ${readOnly ? "" : "cursor-grab"} ${hidden ? "invisible" : ""}`}>
      <CardFace issue={issue} onOpen={onOpen} />
      {readOnly ? null : <div data-no-drag className="sr-only focus-within:not-sr-only"><MoveSelect issue={issue} onMove={onMove} /></div>}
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
  const [pending, setPending] = useState<{ id: string; to: BoardColumn; index: number } | null>(null);
  const columnsRef = useRef<HTMLDivElement>(null);
  const all = useMemo(() => select(issues.data ?? []), [issues.data, select]);
  const assignees = useMemo(() => assigneesOf(all), [all]);
  const sorted = useMemo(() => groupIssues(filterIssues(all, { state: state === ALL ? null : state, assignee: assignee === ALL ? null : assignee, query: search }), showSetAside), [all, search, state, assignee, showSetAside]);
  const groups = useMemo(() => (pending === null ? sorted : applyMove(sorted, pending.id, pending.to, pending.index)), [sorted, pending]);
  const rows = useMemo(() => Object.values(sorted).flat().sort((a, b) => b.number - a.number), [sorted]);
  const open = all.find((issue) => issue.id === openId) ?? null;
  const moveTo = (issue: BoardIssue, to: BoardColumn) => move.mutate({ issue, to });
  // A drop: show the card in its new place at once, send the state and the position, and take the show back when the board has been read again.
  const drop = (cardId: string, to: BoardColumn, index: number) => {
    const issue = all.find((one) => one.id === cardId);
    if (readOnly || issue === undefined) {
      return;
    }
    const column = groups[to].filter((one) => one.id !== cardId);
    const plan = positionPlan(column.map((one) => one.position), index);
    const shifts = plan.shifts.flatMap((shift) => (column[shift.at] === undefined ? [] : [{ issue: column[shift.at] as BoardIssue, position: shift.position }]));
    setPending({ id: cardId, to, index });
    move.mutate({ issue, to, position: plan.position, shifts }, { onSettled: () => setPending(null) });
  };
  const { drag, settle, press, overlayRef, cardSize } = useBoardDrag({ root: columnsRef, enabled: !readOnly, onDrop: drop });
  const dragging = drag.phase === DragPhase.Dragging ? drag : null;
  const flat = useMemo(() => Object.values(groups).flat(), [groups]);
  const lifted = dragging === null ? (settle === null ? null : (flat.find((one) => one.id === settle.cardId) ?? null)) : (flat.find((one) => one.id === dragging.cardId) ?? null);
  const slotColumn = dragging === null ? null : (dragging.overColumn ?? dragging.from);
  const slotIndex = dragging === null ? 0 : dragging.overColumn === null ? dragging.fromIndex : dragging.overIndex;
  const announce = dragging === null || lifted === null ? "" : dragging.overColumn === null ? `Moving #${lifted.number}. Not over a column. Press Escape to cancel.` : `Moving #${lifted.number}. Over ${BOARD_COLUMNS.find((one) => one.id === dragging.overColumn)?.label ?? ""}, place ${dragging.overIndex + 1}. Press Escape to cancel.`;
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
        issues.isPending ? <Skeleton className="h-40" aria-busy="true" /> : <TaskList issues={rows} onOpen={(issue) => setOpenId(issue.id)} onMove={moveTo} readOnly={readOnly} />
      ) : issues.isPending ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-busy="true">
          {BOARD_COLUMNS.map((column) => (
            <Skeleton key={column.id} className="h-40" />
          ))}
        </div>
      ) : (
        <FadeScroll
          axis="x"
          ref={columnsRef}
          role="group"
          aria-label="Board columns"
          tabIndex={0}
          data-slot="board-columns"
          data-dragging={dragging === null ? undefined : ""}
          className={`flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto data-dragging:snap-none rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${BOARD_THIN_SCROLLBAR}`}
        >
          {BOARD_COLUMNS.map((column) => {
            const cards = groups[column.id].filter((one) => one.id !== dragging?.cardId);
            const slotAt = slotColumn === column.id ? Math.min(slotIndex, cards.length) : -1;
            const allowed = dragging === null || dragging.allowed.includes(column.id);
            // One ghost for every column: a faded dashed copy of the card, as tall as the card will be where it lands.
            const slot =
              lifted === null || dragging === null ? null : (
                <li key="slot" data-slot="board-ghost" data-issue={lifted.id} className={`${CARD_SURFACE} board-ghost-in border-dashed opacity-40`}><CardFace issue={lifted} /></li>
              );
            // One flat keyed list: the ghost keeps its element when its place changes, so its entry animation plays once.
            const items = cards.map((issue, at) => <Card key={issue.id} issue={issue} onOpen={() => setOpenId(issue.id)} onMove={(to) => moveTo(issue, to)} onPress={(event) => press(event, issue, column.id, at)} hidden={settle?.cardId === issue.id} readOnly={readOnly} />);
            if (slot !== null && slotAt >= 0) {
              items.splice(slotAt, 0, slot);
            }
            return (
              <section
                key={column.id}
                aria-label={column.label}
                data-column={column.id}
                data-over={dragging?.overColumn === column.id ? "" : undefined}
                className={`flex min-h-0 w-[85%] shrink-0 snap-start flex-col gap-1 rounded-xl border border-transparent bg-muted/50 p-2 transition-[background-color,border-color,opacity] sm:w-72 sm:max-w-80 ${dragging?.overColumn === column.id && column.id !== dragging.from ? "ring-2 ring-inset ring-[color-mix(in_oklch,var(--board-type)_60%,transparent)] bg-muted" : ""} ${allowed ? "" : "opacity-50"}`}
              >
                <ColumnHeader state={column.id} label={column.label} count={groups[column.id].length} {...(readOnly || column.id !== ISSUE_STATE.Open ? {} : { onAdd: () => setCreating(true) })} />
                <FadeScroll data-slot="board-cards" className={`flex min-h-24 min-w-0 flex-1 flex-col gap-2 overflow-y-auto ${BOARD_THIN_SCROLLBAR}`}>
                  {cards.length === 0 && slotAt < 0 ? <DropPlaceholder>{dragging === null ? "No tasks" : allowed ? "Drop tasks here" : "Cannot move here"}</DropPlaceholder> : null}
                  <ul className="flex flex-col gap-2">
                    {items}
                  </ul>
                  {readOnly || column.id !== ISSUE_STATE.Open ? null : <NewTaskRow onClick={() => setCreating(true)} />}
                </FadeScroll>
              </section>
            );
          })}
        </FadeScroll>
      )}
      {lifted === null ? null : createPortal(
        <div
          ref={overlayRef}
          data-slot="board-drag-overlay"
          aria-hidden="true"
          // Only the compositor moves it: while held, the hook sets the transform on each pointer move; on a drop it flies to its place with a CSS transition on transform.
          style={
            dragging !== null
              ? { position: "fixed", left: 0, top: 0, width: cardSize.width, pointerEvents: "none", zIndex: 60, willChange: "transform" }
              : { position: "fixed", left: 0, top: 0, width: settle?.width ?? cardSize.width, pointerEvents: "none", zIndex: 60, willChange: "transform", transitionProperty: settle?.flying === true ? "transform" : "none", transitionDuration: "180ms", transitionTimingFunction: "ease-out", transform: settle?.flying === true ? `translate3d(${settle.x}px, ${settle.y}px, 0)` : `translate3d(${settle?.x ?? 0}px, ${settle?.y ?? 0}px, 0) rotate(2.5deg) scale(1.03)` }
          }
          className={`${CARD_SURFACE} cursor-grabbing shadow-xl ring-1 ring-foreground/10`}
        >
          <CardFace issue={lifted} />
        </div>,
        document.body,
      )}
      <p role="status" className="sr-only">{announce}</p>
      <CreateDialog open={creating} onClose={() => setCreating(false)} scope={scope} assignees={assignees} />
      <IssueDialog issue={open} onClose={() => setOpenId(null)} onMove={moveTo} readOnly={readOnly} />
    </div>
  );
}
