import { useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ChromeSwitch } from "@/components/ChromeSwitch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { messageOf } from "../../lib/Errors";
import { formatRelative } from "../../lib/Format";
import { CollectionToolbar, FilterGroup } from "../settings/CollectionToolbar";
import { useLabelCatalogue } from "../labels/Labels";
import { BOARD_COLUMNS, ISSUE_STATE, TASKS_VIEWS, assigneeLabel, assigneesOf, filterIssues, groupIssues, isSetAside, parseAssignee, readTasksView, stateLabel, targetsOf, writeTasksView } from "./Board";
import type { BoardColumn, BoardIssue, BoardScope, IssueStateId, TasksView } from "./Board";
import { DragPhase, applyMove, positionPlan } from "./BoardDrag";
import { CARD_SURFACE, COLUMN_BACKGROUND, CardFace, ColumnHeader, DropPlaceholder, NewTaskRow } from "./BoardParts";
import { FadeScroll } from "@/components/ui/fade-scroll";
import { BOARD_STRIP_CLASS, CARD_CONTAIN } from "./BoardStyle";
import { BOARD_THIN_SCROLLBAR } from "./BoardScroll";
import { IssueDescriptionField } from "./IssueDescription";
import { IssueDialog } from "./IssueDialog";
import { useBoardDrag } from "./useBoardDrag";
import { MilestonesDialog, MilestoneSelect } from "./Milestones";
import type { MilestoneItem } from "./Milestones";
import { useCreateIssue, useIssueReference, useIssues, useMilestones, useMoveIssue } from "./useBoard";

export type { BoardScope } from "./Board";


const ALL = "";
const PLAIN = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

function CreateDialog({ open, onClose, scope, assignees, milestones, initialMilestone }: {
  open: boolean;
  onClose: () => void;
  scope: BoardScope;
  assignees: { ref: string; label: string }[];
  milestones: readonly MilestoneItem[];
  initialMilestone: string;
}) {
  const create = useCreateIssue(scope);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [milestoneId, setMilestoneId] = useState(initialMilestone);
  const [assignee, setAssignee] = useState(ALL);
  const submit = () =>
    create.mutate(
      { title: title.trim(), ...(body === "" ? {} : { body }), ...(milestoneId === "" ? {} : { milestoneId }), ...(parseAssignee(assignee) === null ? {} : { assignee: parseAssignee(assignee) as NonNullable<ReturnType<typeof parseAssignee>> }) },
      { onSuccess: () => { setTitle(""); setBody(""); setAssignee(ALL); setMilestoneId(initialMilestone); onClose(); } },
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
          <IssueDescriptionField value={body} onChange={setBody} rows={4} />
          {milestones.length === 0 ? null : <MilestoneSelect milestones={milestones} value={milestoneId} onChange={setMilestoneId} />}
          {assignees.length === 0 ? null : (
            <div className="flex flex-col gap-1 text-sm font-medium">
              <label htmlFor="new-task-assignee">Assignee</label>
              <ChoiceSelect id="new-task-assignee" value={assignee} onChange={setAssignee} options={[
                { value: ALL, label: "Nobody" },
                ...assignees.map((one) => ({ value: one.ref, label: one.label })),
              ]} />
            </div>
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
    <li data-slot="board-card" data-issue={issue.id} onPointerDown={readOnly ? undefined : onPress} className={`${CARD_SURFACE} ${CARD_CONTAIN} relative ${readOnly ? "" : "cursor-grab"} ${hidden ? "invisible" : ""}`}>
      <CardFace issue={issue} onOpen={onOpen} />
      {readOnly ? null : <div data-no-drag className="sr-only focus-within:not-sr-only has-aria-expanded:not-sr-only"><MoveSelect issue={issue} onMove={onMove} /></div>}
    </li>
  );
}

function MoveSelect({ issue, onMove }: { issue: BoardIssue; onMove: (to: BoardColumn) => void }) {
  const targets = targetsOf(issue);
  return targets.length === 0 ? null : (
    <ChoiceSelect size="sm" aria-label={`Move #${issue.number} to`} value={null} placeholder="Move to…" onChange={onMove} options={targets.map((target) => ({ value: target.id, label: target.label }))} />
  );
}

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

type BoardSelection = { readonly kind: "card"; readonly id: string }
  | { readonly kind: "reference"; readonly projectId: string; readonly number: number };

const everything = (issues: BoardIssue[]): BoardIssue[] => issues;

export function BoardView({ scope, title, showTitle = false, readOnly = false, select = everything }: { scope: BoardScope; title: string; showTitle?: boolean; readOnly?: boolean; select?: (issues: BoardIssue[]) => BoardIssue[] }) {
  const [labelFilter, setLabelFilter] = useState(ALL);
  const issues = useIssues(scope);
  const move = useMoveIssue();
  const [search, setSearch] = useState("");
  const [state, setState] = useState<IssueStateId | typeof ALL>(ALL);
  const [assignee, setAssignee] = useState(ALL);
  const [showSetAside, setShowSetAside] = useState(false);
  const [view, setView] = useState<TasksView>(() => readTasksView());
  const [creating, setCreating] = useState(false);
  const [selection, setSelection] = useState<BoardSelection | null>(null);
  const [milestoneFilter, setMilestoneFilter] = useState(ALL);
  const [managingMilestones, setManagingMilestones] = useState(false);
  const projectId = scope.kind === "project" ? scope.projectId : null;
  const { items: projectLabels, categories } = useLabelCatalogue(projectId ?? undefined, projectId !== null);
  const [categoryFilter, setCategoryFilter] = useState(ALL);
  const selectedCategory = categories.some((one) => one.id === categoryFilter) ? categoryFilter : ALL;
  const categoryByLabel = useMemo(() => {
    const names = new Map(categories.map((one) => [one.id, one.name]));
    return new Map(projectLabels.map((one) => [one.name, names.get(one.categoryId ?? "") ?? ""]));
  }, [categories, projectLabels]);
  const categoryLabels = useMemo(() => new Set(projectLabels.filter((one) => one.categoryId === selectedCategory).map((one) => one.name)), [projectLabels, selectedCategory]);
  const milestones = useMilestones(projectId);
  const [pending, setPending] = useState<{ id: string; to: BoardColumn; index: number } | null>(null);
  const columnsRef = useRef<HTMLDivElement>(null);
  const all = useMemo(() => select(issues.data ?? []), [issues.data, select]);
  const assignees = useMemo(() => assigneesOf(all), [all]);
  const labelNames = [...new Set(all.flatMap((issue) => issue.labels))].sort((a, b) => a.localeCompare(b));
  const selectedLabel = labelNames.includes(labelFilter) ? labelFilter : ALL;
  const sorted = useMemo(() => {
    const scoped = all.filter((issue) => (milestoneFilter === ALL || issue.milestoneId === milestoneFilter) && (selectedLabel === ALL || issue.labels.includes(selectedLabel)));
    return groupIssues(filterIssues(scoped, {
      state: state === ALL ? null : state, assignee: assignee === ALL ? null : assignee, query: search, categoryByLabel,
      ...(selectedCategory === ALL ? {} : { categoryLabels }),
    }), showSetAside);
  }, [all, milestoneFilter, selectedLabel, selectedCategory, categoryLabels, categoryByLabel, search, state, assignee, showSetAside]);
  const groups = useMemo(() => (pending === null ? sorted : applyMove(sorted, pending.id, pending.to, pending.index)), [sorted, pending]);
  const rows = useMemo(() => Object.values(sorted).flat().sort((a, b) => b.number - a.number), [sorted]);
  const local = all.find((issue) => selection?.kind === "card"
    ? issue.id === selection.id
    : selection?.kind === "reference" && issue.projectId === selection.projectId && issue.number === selection.number);
  const target = selection?.kind === "reference" && local === undefined ? selection : null;
  const { data: referenced, isPending: referencePending, isError: referenceFailed, refetch: retryReference } = useIssueReference(target);
  const open = local ?? (target === null ? null : referenced ?? null);
  const selectCard = (id: string) => setSelection({ kind: "card", id });
  const moveTo = (issue: BoardIssue, to: BoardColumn) => move.mutate({ issue, to });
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
            <ChoiceSelect size="sm" aria-label="Filter by assignee" value={assignee} onChange={setAssignee} options={[
              { value: ALL, label: "All assignees" },
              ...assignees.map((one) => ({ value: one.ref, label: one.label })),
            ]} />
            <ChoiceSelect size="sm" aria-label="Filter by label" value={selectedLabel} onChange={setLabelFilter} options={[
              { value: ALL, label: "All labels" },
              ...labelNames.map((name) => ({ value: name, label: name })),
            ]} />
            {categories.length === 0 ? null : <ChoiceSelect size="sm" aria-label="Filter by label category" value={selectedCategory} onChange={setCategoryFilter}
              options={[{ value: ALL, label: "All categories" }, ...categories.map((category) => ({ value: category.id, label: category.name }))]} />}
            {milestones.data === undefined || milestones.data.length === 0 ? null : (
              <ChoiceSelect size="sm" aria-label="Filter by milestone" value={milestoneFilter} onChange={setMilestoneFilter} options={[
                { value: ALL, label: "All milestones" },
                ...milestones.data.map((milestone) => ({ value: milestone.id, label: milestone.title })),
              ]} />
            )}
            {projectId === null || readOnly ? null : <Button type="button" size="sm" variant="outline" onClick={() => setManagingMilestones(true)}>Milestones</Button>}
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
        issues.isPending ? <Skeleton className="h-40" aria-busy="true" /> : <TaskList issues={rows} onOpen={(issue) => selectCard(issue.id)} onMove={moveTo} readOnly={readOnly} />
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
          className={`${BOARD_STRIP_CLASS} ${BOARD_THIN_SCROLLBAR}`}
        >
          {BOARD_COLUMNS.map((column) => {
            const cards = groups[column.id].filter((one) => one.id !== dragging?.cardId);
            const slotAt = slotColumn === column.id ? Math.min(slotIndex, cards.length) : -1;
            const allowed = dragging === null || dragging.allowed.includes(column.id);
            const slot =
              lifted === null || dragging === null ? null : (
                <li key="slot" data-slot="board-ghost" data-issue={lifted.id} className={`${CARD_SURFACE} board-ghost-in border-dashed opacity-40`}><CardFace issue={lifted} /></li>
              );
            const items = cards.map((issue, at) => <Card key={issue.id} issue={issue} onOpen={() => selectCard(issue.id)} onMove={(to) => moveTo(issue, to)} onPress={(event) => press(event, issue, column.id, at)} hidden={settle?.cardId === issue.id} readOnly={readOnly} />);
            if (slot !== null && slotAt >= 0) {
              items.splice(slotAt, 0, slot);
            }
            return (
              <section
                key={column.id}
                aria-label={column.label}
                data-column={column.id}
                data-over={dragging?.overColumn === column.id ? "" : undefined}
                className={`flex min-h-0 w-[85%] shrink-0 snap-start flex-col gap-1 rounded-xl border border-transparent p-2 transition-[background-color,border-color,opacity] sm:w-72 sm:max-w-80 ${dragging?.overColumn === column.id && column.id !== dragging.from ? "ring-2 ring-inset ring-[color-mix(in_oklch,var(--board-type)_60%,transparent)] bg-muted" : COLUMN_BACKGROUND} ${allowed ? "" : "opacity-50"}`}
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
      <CreateDialog key={milestoneFilter} open={creating} onClose={() => setCreating(false)} scope={scope} assignees={assignees} milestones={milestones.data ?? []} initialMilestone={milestoneFilter} />
      {managingMilestones && projectId !== null ? (
        <MilestonesDialog projectId={projectId} onClose={() => setManagingMilestones(false)} onFilter={(id) => {
          setMilestoneFilter(id);
          setManagingMilestones(false);
        }} />
      ) : null}
      <IssueDialog
        issue={open}
        onClose={() => setSelection(null)}
        onMove={moveTo}
        readOnly={readOnly || (local === undefined && scope.kind === "session")}
        onOpenIssue={(projectId, number) => setSelection({ kind: "reference", projectId, number })}
        {...(target === null || open !== null ? {} : { reference: {
          number: target.number,
          status: referencePending ? "Loading task?" : referenceFailed ? "The task could not be loaded." : "This project has no task with that number.",
          ...(referenceFailed ? { retry: () => void retryReference() } : {}),
        } })}
      />
    </div>
  );
}
