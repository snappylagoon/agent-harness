import { CircleCheckIcon, CircleIcon, EllipsisIcon, PlusIcon, SquareCheckBigIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { ISSUE_STATE, assigneeLabel, isSetAside, workerOf } from "./Board";
import type { BoardIssue, IssueStateId } from "./Board";
import { PRIORITY_BARS, labelDotColor } from "./BoardStyle";
import type { Priority } from "./BoardStyle";

// The pieces of the board look (a Kanban like Plane or Linear): the status icon, the column header, the card face, the priority and label chips, the empty-column
// drop box and the "New task" row. They only take props; the colours come from the tokens `--board-*` of theme/tokens.css.

const PLAIN = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

/** A circle with a pie inside: `fraction` of a full turn, from the top, clockwise. */
function PieIcon({ fraction, className }: { fraction: 0.5 | 0.75; className: string }) {
  const pie = fraction === 0.5 ? "M8 8 L8 5 A3 3 0 0 1 8 11 Z" : "M8 8 L8 5 A3 3 0 1 1 5 8 Z";
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" className={className}>
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d={pie} fill="currentColor" />
    </svg>
  );
}

/** The icon of a state: an empty circle, a half and a three-quarter pie (orange), a green check. */
export function StatusIcon({ state, className = "size-4" }: { state: IssueStateId; className?: string }) {
  switch (state) {
    case ISSUE_STATE.Open:
      return <CircleIcon aria-hidden="true" data-status={state} className={`${className} text-(--board-open)`} />;
    case ISSUE_STATE.InProgress:
      return <PieIcon fraction={0.5} className={`${className} text-(--board-progress)`} />;
    case ISSUE_STATE.InReview:
      return <PieIcon fraction={0.75} className={`${className} text-(--board-progress)`} />;
    case ISSUE_STATE.Closed:
      return <CircleCheckIcon aria-hidden="true" data-status={state} className={`${className} text-(--board-done)`} />;
    default: {
      const never: never = state;
      return never;
    }
  }
}

export function CountPill({ count, label }: { count: number; label?: string }) {
  return <span data-slot="board-count" aria-label={label} className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular-nums">{count}</span>;
}

/** The head of a column: the status icon, the name, the count, then an add button (when `onAdd`) and a menu button (when `onMenu`). One chrome row high. */
export function ColumnHeader({ state, label, count, onAdd, onMenu }: { state: IssueStateId; label: string; count: number; onAdd?: () => void; onMenu?: () => void }) {
  return (
    <div data-slot="board-column-head" className="flex h-(--chrome-height) shrink-0 items-center gap-2 px-1">
      <StatusIcon state={state} />
      <h3 className="min-w-0 truncate text-sm font-medium">{label}</h3>
      <CountPill count={count} />
      <span className="ml-auto flex shrink-0 items-center gap-0.5">
        {onAdd === undefined ? null : (
          <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label={`Add a task to ${label}`} title="New task" onClick={onAdd}>
            <PlusIcon aria-hidden="true" />
          </Button>
        )}
        {onMenu === undefined ? null : (
          <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label={`${label} menu`} onClick={onMenu}>
            <EllipsisIcon aria-hidden="true" />
          </Button>
        )}
      </span>
    </div>
  );
}

/** Signal bars (four, `PRIORITY_BARS` filled) in their own rounded chip. */
export function PriorityChip({ priority }: { priority: Priority }) {
  const filled = PRIORITY_BARS[priority];
  return (
    <span data-slot="board-priority" data-priority={priority} title={`Priority: ${priority}`} className="inline-flex h-5 shrink-0 items-center rounded-md border bg-background/60 px-1 text-(--board-priority)">
      <svg viewBox="0 0 16 16" width="14" height="14" role="img" aria-label={`Priority ${priority}`}>
        {[0, 1, 2, 3].map((bar) => (
          <rect key={bar} x={1.5 + bar * 3.6} y={12 - (bar + 1) * 2.6} width="2.4" height={(bar + 1) * 2.6} rx="0.6" fill="currentColor" opacity={bar < filled ? 1 : 0.28} />
        ))}
      </svg>
    </span>
  );
}

/** A label with a coloured dot; the colour comes from the text (`labelHue`). Long text is cut. */
export function LabelChip({ label }: { label: string }) {
  return (
    <span data-slot="board-label" className="inline-flex h-5 min-w-0 max-w-32 shrink items-center gap-1 rounded-md border bg-background/60 px-1.5 text-xs">
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: labelDotColor(label) }} />
      <span className="truncate">{label}</span>
    </span>
  );
}

/** The key line (a type icon and `#number`), the title, and a row of chips. Shows a chip only for data the card has. `onOpen` makes the title and key a button. */
export function CardFace({ issue, priority, onOpen }: { issue: BoardIssue; priority?: Priority | undefined; onOpen?: (() => void) | undefined }) {
  const owner = assigneeLabel(issue);
  const worker = workerOf(issue);
  const showWorker = worker !== null && worker !== owner;
  const done = issue.state === ISSUE_STATE.Closed;
  const head = (
    <>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <SquareCheckBigIcon aria-hidden="true" className="size-3.5 text-(--board-type)" />
        #{issue.number}
      </span>
      <span className={done ? "line-clamp-3 font-medium text-muted-foreground" : "line-clamp-3 font-medium"} style={PLAIN}>{issue.title}</span>
    </>
  );
  const hasChips = priority !== undefined || issue.labels.length > 0 || owner !== "" || showWorker || isSetAside(issue);
  return (
    <>
      {onOpen === undefined ? <div className="flex flex-col gap-1">{head}</div> : <button type="button" onClick={onOpen} className="flex flex-col gap-1 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50">{head}</button>}
      {hasChips ? (
        <div data-slot="board-chips" className="flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden">
          {priority === undefined ? null : <PriorityChip priority={priority} />}
          {issue.labels.map((label) => <LabelChip key={label} label={label} />)}
          {owner === "" ? null : <span className="truncate text-xs text-muted-foreground">{owner}</span>}
          {showWorker ? <span className="truncate text-xs text-muted-foreground">{worker}</span> : null}
          {isSetAside(issue) ? <Badge variant="outline">{(issue.closeReason ?? "").replace("_", " ")}</Badge> : null}
        </div>
      ) : null}
    </>
  );
}

/** The class of the card surface: a rounded, softly bordered, lightly shadowed card. */
export const CARD_SURFACE = "flex flex-col gap-1.5 rounded-lg border bg-card/90 p-2.5 text-sm text-card-foreground shadow-xs transition-shadow hover:shadow-sm";

/** The dashed box of a column with no card (or the slot a dragged card will take); `height` is the dragged card's height. */
export function DropPlaceholder({ children, height }: { children?: ReactNode; height?: number | undefined }) {
  return (
    <div data-slot="board-slot" style={height === undefined ? undefined : { height }} className="board-ghost-in flex min-h-12 items-center justify-center rounded-lg border border-dashed border-(--board-slot) bg-(--board-slot-fill) text-xs text-muted-foreground">
      {children}
    </div>
  );
}

/** The "New task" row at the end of a column. */
export function NewTaskRow({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" aria-label="New task in this column" className="h-(--chrome-control-height) shrink-0 justify-start text-muted-foreground" onClick={onClick}>
      <PlusIcon aria-hidden="true" data-icon="inline-start" />
      New task
    </Button>
  );
}
