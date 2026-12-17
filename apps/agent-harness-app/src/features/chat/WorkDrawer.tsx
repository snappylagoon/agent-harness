import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import { CollapsibleContent } from "@/components/ui/collapsible";
import { TraceCollapsible, TraceCollapsibleTrigger, TraceLine, TraceTitle } from "@/components/ui/trace";
import { Placement, WorkPhase, elapsedOf, formatElapsed } from "../../feed/TurnWork";
import type { TurnWork } from "../../feed/TurnWork";
import type { TurnView } from "../../feed/TurnView";
import { FINAL_ANCHOR } from "./TranscriptJump";
import { setDrawerOpen, useDrawerOpen, useSecondClock } from "./WorkDrawerState";

// How a turn's rows are laid out: the steps live under "Working for Ns" while the turn goes, and fold into ONE "Worked for X" row when it ends
// (docs/APP.md, "Working and Worked for"). `feed/TurnWork.ts` decides what folds; this file only draws it.


/** The live row: "Working for 12s". The seconds change every second, so the row is not announced (the spinner row carries the status). */
function WorkingHeader({ view }: { readonly view: TurnView }): ReactNode {
  const now = useSecondClock();
  // A turn whose feed carried no time is counted from the moment this row first showed.
  const [seen] = useState(() => Date.now());
  const length = formatElapsed(Math.max(0, elapsedOf({ live: true, startedAt: view.startedAt ?? seen, endedAt: null }, now) ?? 0));
  return (
    <p data-slot="work-header" aria-live="off" className="text-sm text-muted-foreground tabular-nums">
      {length === null ? "Working" : `Working for ${length}`}
    </p>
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
 * The parts of the turn in order. `nodes[i]` is the drawn part `i`; `tail` is the reasoning still open at the end (a step). While the turn works the nodes are
 * listed as they are under the "Working for" row; once it ended the steps are inside one drawer, put where the first step was, and what stays out keeps its order.
 */
export function WorkLayout({ view, work, nodes: parts, tail }: { readonly view: TurnView; readonly work: TurnWork; readonly nodes: readonly ReactNode[]; readonly tail: ReactNode }): ReactNode {
  if (work.phase === WorkPhase.Queued) return null;
  // The final message carries the anchor the message rail jumps to (`TranscriptJump.tsx`); it is placed outside the drawer, so the anchor never is inside it.
  const nodes = parts.map((node, at) => (at === work.final ? <div key="final" data-anchor={FINAL_ANCHOR} className="min-w-0">{node}</div> : node));
  if (work.phase === WorkPhase.Working) {
    return (
      <>
        <WorkingHeader view={view} />
        {nodes.map((node, at) => (
          <Fragment key={at}>{node}</Fragment>
        ))}
        {tail}
      </>
    );
  }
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
  const folded = work.placements.indexOf(Placement.Drawer);
  const at = folded === -1 ? (work.final ?? nodes.length) : folded;
  const steps = nodes.flatMap((node, index) => (work.placements[index] === Placement.Drawer ? [<Fragment key={index}>{node}</Fragment>] : []));
  return (
    <>
      {nodes.map((node, index) => (
        <Fragment key={index}>
          {index === at ? (
            <WorkDrawer view={view}>
              {steps}
              {tail}
            </WorkDrawer>
          ) : null}
          {work.placements[index] === Placement.Drawer ? null : node}
        </Fragment>
      ))}
      {at >= nodes.length ? (
        <WorkDrawer view={view}>
          {steps}
          {tail}
        </WorkDrawer>
      ) : null}
    </>
  );
}
