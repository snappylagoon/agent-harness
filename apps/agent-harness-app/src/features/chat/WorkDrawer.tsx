import { cn } from "cn";
import { BotIcon, Loader2Icon } from "lucide-react";
import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import { CollapsibleContent } from "@/components/ui/collapsible";
import { TraceCollapsible, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { TurnStage } from "../../feed/TurnStage";
import type { ToolView } from "../../feed/Reducer";
import { Placement, WorkPhase, activityOf, activityText, elapsedOf, formatElapsed, sectionSpanOf, turnSpinnerStatus } from "../../feed/TurnWork";
import type { WorkSpan } from "../../feed/TurnWork";
import type { TurnWork } from "../../feed/TurnWork";
import type { TurnView } from "../../feed/TurnView";
import { FINAL_ANCHOR } from "./TranscriptJump";
import { setDrawerOpen, useDrawerOpen, useSecondClock } from "./WorkDrawerState";
import { useStickyWorkDrawer } from "./WorkDrawerSticky";


const STICKY_TRIGGER = "data-[stuck=true]:sticky data-[stuck=true]:z-20 data-[stuck=true]:bg-background data-[stuck=true]:py-1.5 data-[stuck=true]:rounded-none data-[header-position=sticky]:shadow-[0_1px_0_var(--border)]";

function useWorkingLength(span: WorkSpan): string | null {
  const now = useSecondClock();
  const [seen] = useState(() => Date.now());
  return formatElapsed(Math.max(0, elapsedOf({ live: true, startedAt: span.startedAt ?? seen, endedAt: null }, now) ?? 0));
}

/** The only part that ticks: a section that has ended is plain text and does not render every second. */
function RunningLength({ span }: { readonly span: WorkSpan }): ReactNode {
  const length = useWorkingLength(span);
  return length === null ? "Working" : `Working for ${length}`;
}

function sectionLength(span: WorkSpan): ReactNode {
  if (span.live || span.endedAt === null) return <RunningLength span={span} />;
  const length = formatElapsed(elapsedOf(span, 0));
  return length === null ? "Working" : `Working for ${length}`;
}

function WorkingTitle({ span, activity, active, label }: { readonly span: WorkSpan; readonly activity: string | null; readonly active: boolean; readonly label?: string }): ReactNode {
  return (
    <TraceTitle data-slot="work-header" aria-live="off" className={cn("tabular-nums", active && "shimmer")}>
      {label === undefined ? null : `${label} · `}
      {sectionLength(span)}
      {activity === null ? null : (
        <>
          {" · "}
          <span data-slot="work-activity">{activity}</span>
        </>
      )}
    </TraceTitle>
  );
}

function WorkingDrawer({ drawerId, view, span, active, harnessName, label, children, recipientOf }: { readonly drawerId: string; readonly view: TurnView; readonly span: WorkSpan; readonly active: boolean; readonly harnessName: string | null; readonly label?: string; readonly children: ReactNode; readonly recipientOf?: (tool: ToolView) => string | undefined }): ReactNode {
  const open = useDrawerOpen(drawerId);
  const sticky = useStickyWorkDrawer(open);
  const hasOutput = view.parts.length > 0 || view.streaming !== "" || view.reasoning !== "";
  const text = active && hasOutput ? activityText(activityOf(view, recipientOf)) : null;
  return (
    <TraceCollapsible
      ref={sticky.rootRef}
      open={open}
      onOpenChange={(next) => sticky.onOpenChange(next, (value) => setDrawerOpen(drawerId, value))}
      data-slot="work-drawer"
      data-open={open ? "true" : "false"}
      data-header-position={sticky.position}
    >
      <TraceCollapsibleTrigger
        ref={sticky.triggerRef}
        data-slot="work-drawer-trigger"
        data-stuck={open ? "true" : "false"}
        data-header-position={sticky.position}
        style={sticky.triggerStyle}
        className={STICKY_TRIGGER}
      >
        <TraceLine status={active ? "running" : undefined}>
          {label === undefined ? null : <TraceIcon><BotIcon /></TraceIcon>}
          <WorkingTitle span={span} activity={text} active={active} label={label} />
        </TraceLine>
      </TraceCollapsibleTrigger>
      <CollapsibleContent data-slot="work-drawer-content" className="min-w-0">
        <div role="region" aria-label="Work steps" className="flex flex-col gap-2 pt-2">
          {children}
          {open && active ? <WorkingSpinner view={view} harnessName={harnessName} /> : null}
        </div>
      </CollapsibleContent>
    </TraceCollapsible>
  );
}

function WorkDrawer({ drawerId, span, label, children }: { readonly drawerId: string; readonly span: WorkSpan; readonly label?: string; readonly children: ReactNode }): ReactNode {
  const open = useDrawerOpen(drawerId);
  const sticky = useStickyWorkDrawer(open);
  const length = formatElapsed(elapsedOf(span, 0));
  return (
    <TraceCollapsible
      ref={sticky.rootRef}
      open={open}
      onOpenChange={(next) => sticky.onOpenChange(next, (value) => setDrawerOpen(drawerId, value))}
      data-slot="work-drawer"
      data-open={open ? "true" : "false"}
      data-header-position={sticky.position}
    >
      <TraceCollapsibleTrigger
        ref={sticky.triggerRef}
        data-slot="work-drawer-trigger"
        data-stuck={open ? "true" : "false"}
        data-header-position={sticky.position}
        style={sticky.triggerStyle}
        className={STICKY_TRIGGER}
      >
        <TraceLine>
          {label === undefined ? null : <TraceIcon><BotIcon /></TraceIcon>}
          <TraceTitle>{label === undefined ? null : `${label} · `}{length === null ? "Worked" : `Worked for ${length}`}</TraceTitle>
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
function WorkingSpinner({ view, harnessName }: { readonly view: TurnView; readonly harnessName: string | null }): ReactNode {
  const status = turnSpinnerStatus(view, harnessName);
  return (
    <div data-slot="turn-spinner-row" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2Icon aria-label={status.aria} role="status" data-slot="turn-spinner" className="size-4 shrink-0 motion-safe:animate-spin" />
      <span aria-hidden="true">{status.label}</span>
    </div>
  );
}


export function WorkLayout({
  view,
  work,
  nodes: parts,
  tail,
  harnessName = null,
  label,
  recipientOf,
}: {
  readonly view: TurnView;
  readonly work: TurnWork;
  readonly nodes: readonly ReactNode[];
  readonly tail: ReactNode;
  readonly harnessName?: string | null;
  readonly label?: string;
  readonly recipientOf?: (tool: ToolView) => string | undefined;
}): ReactNode {
  if (work.phase === WorkPhase.Queued) return null;
  const nodes = parts.map((node, at) => (at === work.final ? <div key="final" data-anchor={FINAL_ANCHOR} className="min-w-0">{node}</div> : node));
  if (work.phase === WorkPhase.Plain) {
    return (
      <>
        {label === undefined ? null : <TraceLine><TraceIcon><BotIcon /></TraceIcon><TraceTitle>{label}</TraceTitle></TraceLine>}
        {nodes.map((node, at) => (
          <Fragment key={at}>{node}</Fragment>
        ))}
        {tail}
      </>
    );
  }
  const working = work.phase === WorkPhase.Working;
  const foldedAt = (index: number): boolean => {
    const placement = work.placements[index];
    return placement === Placement.Drawer || (working && placement === Placement.Final);
  };
  const chunks: { readonly at: number; readonly nodes: ReactNode[] }[] = [];
  nodes.forEach((node, index) => {
    if (!foldedAt(index)) return;
    const last = chunks[chunks.length - 1];
    const step = <Fragment key={index}>{node}</Fragment>;
    if (last !== undefined && last.at + last.nodes.length === index) last.nodes.push(step);
    else chunks.push({ at: index, nodes: [step] });
  });
  const running = working && view.state === TurnStage.Running;
  if ((running || label !== undefined) && chunks.length === 0) chunks.push({ at: nodes.length, nodes: [] });
  const drawerAt = new Map<number, ReactNode>(
    chunks.map((chunk, index) => {
      const isLast = index === chunks.length - 1;
      const children = isLast ? [...chunk.nodes, tail] : chunk.nodes;
      const drawerId = `${view.turnId}:${chunk.at}`;
      const drawerLabel = index === 0 ? label : undefined;
      const span = sectionSpanOf(view, chunk.at, chunk.nodes.length, index === 0, isLast);
      const drawer = working ? (
        <WorkingDrawer key={drawerId} drawerId={drawerId} view={view} span={span} active={running && isLast} harnessName={harnessName} label={drawerLabel} recipientOf={recipientOf}>
          {children}
        </WorkingDrawer>
      ) : (
        <WorkDrawer key={drawerId} drawerId={drawerId} span={span} label={drawerLabel}>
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
      {drawerAt.get(nodes.length)}
    </>
  );
}
