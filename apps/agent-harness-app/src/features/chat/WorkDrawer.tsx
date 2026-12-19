import { cn } from "cn";
import { Loader2Icon } from "lucide-react";
import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import { CollapsibleContent } from "@/components/ui/collapsible";
import { TraceCollapsible, TraceCollapsibleTrigger, TraceLine, TraceTitle } from "@/components/ui/trace";
import { TurnStage } from "../../feed/TurnStage";
import { Placement, WorkPhase, activityOf, activityText, elapsedOf, formatElapsed, turnSpinnerStatus } from "../../feed/TurnWork";
import type { TurnWork } from "../../feed/TurnWork";
import type { TurnView } from "../../feed/TurnView";
import { FINAL_ANCHOR } from "./TranscriptJump";
import { setDrawerOpen, useDrawerOpen, useSecondClock } from "./WorkDrawerState";

// How a turn's rows are laid out: the steps live under a closed "Working for Ns" row while the turn goes and fold into ONE "Worked for X" row when it
// ends (docs/APP.md, "Working and Worked for"). `feed/TurnWork.ts` decides what folds; this file only draws it.
//
//   phase    the drawn section
//   Working  "Working for Ns" (a chevron, `data-slot="work-drawer-trigger"`, closed until the person opens it; the steps, the open reasoning and the text
//            said between them are in the "Work steps" region of `data-slot="work-drawer-content"`), what is placed Outside listed where it came; while
//            `state === Running`, the active (last) working row carries the activity inline ("Working for Ns · Thinking | Running X |
//            Reading Y", "+N more" past three running tools), and the vanilla spinner row (`data-slot="turn-spinner-row"`) sits underneath
//            ("<spinner> Working…", or "<spinner> Waiting for <harness>…" while an external harness prepares the turn).
//   Worked   "Worked for X" (a chevron, closed until the person opens it), the steps in the same region, what is Outside listed where it came
//   Plain    the parts as they are, no row
//
// The open state of both rows is the same per-turn choice (`WorkDrawerState.ts`): a turn with no choice is closed, so a working turn starts closed.

/** The length the live row shows: "12s" from the turn's own start up to now, or from the moment the row first showed when the feed has no time. */
function useWorkingLength(view: TurnView): string | null {
  const now = useSecondClock();
  // A turn whose feed carried no time is counted from the moment this row first showed.
  const [seen] = useState(() => Date.now());
  return formatElapsed(Math.max(0, elapsedOf({ live: true, startedAt: view.startedAt ?? seen, endedAt: null }, now) ?? 0));
}

/** The title of the live row: "Working for 12s", or "Working for 12s · Thinking" while running. The seconds change every second, so the title is not announced (the spinner carries the status). */
function WorkingTitle({ view, activity, active }: { readonly view: TurnView; readonly activity: string | null; readonly active: boolean }): ReactNode {
  const length = useWorkingLength(view);
  const label = length === null ? "Working" : `Working for ${length}`;
  return (
    <TraceTitle data-slot="work-header" aria-live="off" className={cn("tabular-nums", active && "shimmer")}>
      {label}
      {activity === null ? null : (
        <>
          {" · "}
          <span data-slot="work-activity">{activity}</span>
        </>
      )}
    </TraceTitle>
  );
}

/** The live row: "Working for 12s" (or "Working for 12s · <activity>" on the active chunk while running) with a chevron; the steps are in the region it opens. Closed until the person opens it. */
function WorkingDrawer({ view, active, children }: { readonly view: TurnView; readonly active: boolean; readonly children: ReactNode }): ReactNode {
  const open = useDrawerOpen(view.turnId);
  const text = active ? activityText(activityOf(view)) : null;
  return (
    <TraceCollapsible open={open} onOpenChange={(next) => setDrawerOpen(view.turnId, next)} data-slot="work-drawer" data-open={open ? "true" : "false"}>
      <TraceCollapsibleTrigger data-slot="work-drawer-trigger">
        <TraceLine status={active ? "running" : undefined}>
          <WorkingTitle view={view} activity={text} active={active} />
        </TraceLine>
      </TraceCollapsibleTrigger>
      <CollapsibleContent data-slot="work-drawer-content" className="min-w-0">
        <div role="region" aria-label="Work steps" className="flex flex-col gap-2 pt-2">
          {children}
        </div>
      </CollapsibleContent>
    </TraceCollapsible>
  );
}

/** The folded row: "Worked for 1m 16s" with a chevron; the steps are in the region it opens. The choice is kept per turn. */
function WorkDrawer({ view, children }: { readonly view: TurnView; readonly children: ReactNode }): ReactNode {
  const open = useDrawerOpen(view.turnId);
  const length = formatElapsed(elapsedOf(view, 0));
  return (
    <TraceCollapsible open={open} onOpenChange={(next) => setDrawerOpen(view.turnId, next)} data-slot="work-drawer" data-open={open ? "true" : "false"}>
      <TraceCollapsibleTrigger data-slot="work-drawer-trigger">
        <TraceLine>
          <TraceTitle>{length === null ? "Worked" : `Worked for ${length}`}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <CollapsibleContent data-slot="work-drawer-content" className="min-w-0">
        <div role="region" aria-label="Work steps" className="flex flex-col gap-2 pt-2">
          {children}
        </div>
      </CollapsibleContent>
    </TraceCollapsible>
  );
}
/**
 * The vanilla spinner row under the working section while the turn runs: the spinner and "Working…" (or "Waiting for <harness>…" while an external
 * harness prepares the turn). Not drawn while the turn waits for a person.
 */
function WorkingSpinner({ view, harnessName }: { readonly view: TurnView; readonly harnessName: string | null }): ReactNode {
  const status = turnSpinnerStatus(view, harnessName);
  return (
    <div data-slot="turn-spinner-row" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2Icon aria-label={status.aria} role="status" data-slot="turn-spinner" className="size-4 shrink-0 motion-safe:animate-spin" />
      <span aria-hidden="true">{status.label}</span>
    </div>
  );
}


/**
 * The parts of the turn in order. `nodes[i]` is the drawn part `i`; `tail` is the reasoning still open at the end (a step). The folded parts (placed in a
 * drawer, and the last text while the turn works) are cut into chunks wherever an Outside part comes between them: each chunk is one drawer, where the
 * first step of the chunk was, closed until the person opens it (one per-turn choice opens them all); the tail goes at the end of the last chunk;
 * everything placed Outside keeps its place between them and is never hidden in a drawer; the activity line is last. `harnessName` names the external
 * harness of the turn ("Codex", "Antigravity") for the activity line of a turn it is still preparing; null for the built-in one.
 */
export function WorkLayout({
  view,
  work,
  nodes: parts,
  tail,
  harnessName = null,
}: {
  readonly view: TurnView;
  readonly work: TurnWork;
  readonly nodes: readonly ReactNode[];
  readonly tail: ReactNode;
  readonly harnessName?: string | null;
}): ReactNode {
  if (work.phase === WorkPhase.Queued) return null;
  // The final message carries the anchor the message rail jumps to (`TranscriptJump.tsx`); it is placed outside the drawer, so the anchor never is inside it.
  const nodes = parts.map((node, at) => (at === work.final ? <div key="final" data-anchor={FINAL_ANCHOR} className="min-w-0">{node}</div> : node));
  if (work.phase === WorkPhase.Plain) {
    return (
      <>
        {nodes.map((node, at) => (
          <Fragment key={at}>{node}</Fragment>
        ))}
        {tail}
      </>
    );
  }
  const working = work.phase === WorkPhase.Working;
  // What a drawer holds: every step placed in it (a reasoning block, a tool row, the text said between two steps) and, while the turn still works, the last
  // text too (it is the answer so far, not a step yet, but it is not what the person follows while the turn goes). A turn that ended keeps its final
  // message outside, where the message rail's anchor is.
  const foldedAt = (index: number): boolean => {
    const placement = work.placements[index];
    return placement === Placement.Drawer || (working && placement === Placement.Final);
  };
  // The folded parts, in part order, cut into chunks: an Outside part between two folded parts (a steer message, a sub-agent row, a call waiting for an
  // approval or an answer, a report) closes one chunk and opens the next, so what came between two steps stays where it came and the steps before it and
  // after it are separate drawers. A chunk is drawn where its first step was; nothing folded: no chunk at all.
  const chunks: { readonly at: number; readonly nodes: ReactNode[] }[] = [];
  nodes.forEach((node, index) => {
    if (!foldedAt(index)) return;
    const last = chunks[chunks.length - 1];
    const step = <Fragment key={index}>{node}</Fragment>;
    if (last !== undefined && last.at + last.nodes.length === index) last.nodes.push(step);
    else chunks.push({ at: index, nodes: [step] });
  });
  // The tail (the reasoning still streaming) goes at the end of the last chunk; the drawer of the phase is the live row while the turn goes and the folded
  // row once it ended. Every chunk reads the same per-turn open choice (`WorkDrawerState.ts`): one press opens or closes them all.
  const running = working && view.state === TurnStage.Running;
  const drawerAt = new Map<number, ReactNode>(
    chunks.map((chunk, index) => {
      const isLast = index === chunks.length - 1;
      const children = isLast ? [...chunk.nodes, tail] : chunk.nodes;
      const key = `work-chunk-${index}`;
      const drawer = working ? (
        <WorkingDrawer key={key} view={view} active={running && isLast}>
          {children}
        </WorkingDrawer>
      ) : (
        <WorkDrawer key={key} view={view}>
          {children}
        </WorkDrawer>
      );
      return [chunk.at, drawer] as const;
    }),
  );
  return (
    <>
      {nodes.map((node, index) =>
        foldedAt(index) ? (
          drawerAt.get(index) ?? null
        ) : (
          <Fragment key={`outside-${index}`}>{node}</Fragment>
        ),
      )}
      {running ? <WorkingSpinner view={view} harnessName={harnessName} /> : null}
    </>
  );
}
