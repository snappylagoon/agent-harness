import { cn } from "cn";
import { BotIcon } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import type { ReactNode } from "react";

import { CollapsibleContent } from "@/components/ui/collapsible";
import { DotMatrix } from "@/components/ui/dot-matrix/dot-matrix";
import { TraceCollapsible, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { TurnStage } from "../../feed/TurnStage";
import type { ToolView } from "../../feed/Reducer";
import { LiveTurnPhase, describeLiveTurnHeader, describeTurnStatus, formatTurnStatus } from "../../feed/TurnStatus";
import { WorkPhase, activityOf, foldedAt, activityText, sectionEndOf, sectionSpanOf, turnSpinnerStatus } from "../../feed/TurnWork";
import type { WorkSpan } from "../../feed/TurnWork";
import type { TurnWork } from "../../feed/TurnWork";
import type { TurnView } from "../../feed/TurnView";
import { WORKING_TONE } from "../activity/Tone";
import { FINAL_ANCHOR } from "./TranscriptJump";
import { setDrawerOpen, useDrawerOpen, useSecondClock } from "./WorkDrawerState";
import { useStickyWorkDrawer } from "./WorkDrawerSticky";
import { EarlierSteps } from "./EarlierSteps";
import { useFadeScroll } from "../../lib/useFadeScroll";


/**
 * The header has the same box open and closed: `py-1.5` is always there and `-my-1.5` takes it back out of the layout.
 * Padding that appeared only when the drawer opened made the header taller, and the browser's scroll anchoring then moved the whole transcript by the difference.
 */
const STICKY_TRIGGER = "-my-1.5 py-1.5 data-[stuck=true]:sticky data-[stuck=true]:z-20 data-[stuck=true]:bg-background data-[stuck=true]:rounded-none data-[header-position=sticky]:shadow-[0_1px_0_var(--border)]";

/**
 * The panel opens and closes by its height (`--collapsible-panel-height` is `auto` while it rests, so the steps can still grow).
 * The cap sits on the steps list, not on a flex chain above it: a list that may shrink measures as empty while the panel is still 0 tall, and the open would not animate.
 * The cap is the free area above the composer, less the header row and the turn's rows under the drawer.
 * `mt-1.5` starts the list below the header, whose `-my-1.5 py-1.5` box reaches 6px past its own row: the header would cover the top of the list and of its scrollbar.
 * `duration-200` is `DRAWER_ANIMATION_MS`: the transcript holds its scroll anchoring that long (`holdScrollAnchor`).
 */
export const ANIMATED_PANEL = "min-w-0 overflow-hidden h-(--collapsible-panel-height) transition-[height] duration-200 ease-out motion-reduce:transition-none data-starting-style:h-0 data-ending-style:h-0";
const CAPPED_STEPS = "flex mt-1.5 max-h-[calc(var(--transcript-avail)-1.875rem-var(--work-drawer-after,0px))] min-w-0 flex-col gap-2 overflow-y-auto pt-0.5";
const AT_BOTTOM = 8;

/** While the work runs, keep the newest step in view inside the capped drawer, unless the reader scrolled up. */
function useFollowBottom(box: RefObject<HTMLDivElement | null>, enabled: boolean): void {
  useEffect(() => {
    const node = box.current;
    if (!enabled || node === null) return;
    let stuck = true;
    const onScroll = (): void => { stuck = node.scrollHeight - node.clientHeight - node.scrollTop <= AT_BOTTOM; };
    const follow = (): void => { if (stuck) node.scrollTop = node.scrollHeight; };
    node.addEventListener("scroll", onScroll, { passive: true });
    const changes = typeof MutationObserver === "undefined" ? null : new MutationObserver(follow);
    changes?.observe(node, { childList: true, subtree: true, characterData: true });
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(follow);
    sizes?.observe(node);
    follow();
    return () => { node.removeEventListener("scroll", onScroll); changes?.disconnect(); sizes?.disconnect(); };
  }, [box, enabled]);
}

/** Older steps prepended to a section do not move what is in view: the distance to the bottom is kept. */
function useKeptPlace(box: RefObject<HTMLDivElement | null>, older: number | undefined): () => void {
  const place = useRef({ older, fromBottom: 0 });
  const note = (): void => { const node = box.current; if (node !== null) place.current.fromBottom = node.scrollHeight - node.scrollTop; };
  useLayoutEffect(() => {
    const node = box.current;
    if (node !== null && place.current.older !== older && place.current.fromBottom > 0) node.scrollTop = node.scrollHeight - place.current.fromBottom;
    place.current.older = older;
    note();
  });
  return note;
}

/** The scrolling list of steps: it feathers its top and bottom edges while there is more to see. */
function WorkSteps({ stepsRef, older, children }: { readonly stepsRef?: RefObject<HTMLDivElement | null>; readonly older?: number; readonly children: ReactNode }): ReactNode {
  const own = useRef<HTMLDivElement>(null);
  const box = stepsRef ?? own;
  const fade = useFadeScroll<HTMLDivElement>({ ref: box, gutter: "auto" });
  const note = useKeptPlace(box, older);
  return (
    <div ref={fade.ref} onScroll={(event) => { note(); fade.onScroll(event); }} style={fade.style} {...fade.attributes} role="region" aria-label="Work steps" data-scrolling className={CAPPED_STEPS}>
      {children}
    </div>
  );
}

type Earlier = { readonly sessionId: string; readonly turnId: string; readonly before: number };

type LiveHeaderProps = {
  readonly span: WorkSpan;
  readonly phase: LiveTurnPhase;
  readonly harnessName?: string;
  readonly cancelling?: boolean;
  readonly retrying?: string;
  readonly activity?: string;
  readonly active: boolean;
  readonly label?: string;
};

/** Ticks only for live sections whose header displays an elapsed duration. */
function TickingHeader({ span, phase, harnessName, cancelling, retrying, activity, active, label }: LiveHeaderProps): ReactNode {
  const now = useSecondClock();
  return (
    <HeaderContent
      header={describeLiveTurnHeader({ span, now, phase, harnessName, cancelling, retrying, activity, active })}
      active={active}
      label={label}
    />
  );
}

function HeaderContent({ header, active, label }: { readonly header: ReturnType<typeof describeLiveTurnHeader>; readonly active: boolean; readonly label?: string }): ReactNode {
  return (
    <TraceTitle data-slot="work-header" aria-live="off" className={cn("tabular-nums", active && "shimmer")}>
      {label === undefined ? null : `${label} · `}
      {header.title}
      {header.detail === null ? null : (
        <>
          {" · "}
          <span data-slot="work-activity">{header.detail}</span>
        </>
      )}
    </TraceTitle>
  );
}

const phaseUsesClock = (phase: LiveTurnPhase): boolean =>
  phase === LiveTurnPhase.Working || phase === LiveTurnPhase.FinalAnswer || phase === LiveTurnPhase.Finishing;

function WorkingTitle({ span, phase, harnessName, cancelling, retrying, activity, active, label }: LiveHeaderProps): ReactNode {
  const ticks = phaseUsesClock(phase) && (span.live || span.endedAt === null);
  if (ticks) {
    return (
      <TickingHeader
        span={span}
        phase={phase}
        harnessName={harnessName}
        cancelling={cancelling}
        retrying={retrying}
        activity={activity}
        active={active}
        label={label}
      />
    );
  }
  const header = describeLiveTurnHeader({ span, now: 0, phase, harnessName, cancelling, retrying, activity, active });
  return <HeaderContent header={header} active={active} label={label} />;
}

function WorkingDrawer({ drawerId, view, span, active, harnessName, label, children, recipientOf, earlier }: { readonly earlier?: Earlier; readonly drawerId: string; readonly view: TurnView; readonly span: WorkSpan; readonly active: boolean; readonly harnessName: string | null; readonly label?: string; readonly children: ReactNode; readonly recipientOf?: (tool: ToolView) => string | undefined }): ReactNode {
  const open = useDrawerOpen(drawerId);
  const sticky = useStickyWorkDrawer(open);
  const steps = useRef<HTMLDivElement>(null);
  useFollowBottom(steps, open && active);
  const hasOutput = view.parts.length > 0 || view.streaming !== "" || view.reasoning !== "" || (view.loopActivity !== null && view.loopActivity !== undefined && view.loopActivity !== "");
  const phase = active ? (view.phase ?? LiveTurnPhase.Working) : LiveTurnPhase.Working;
  const activity = active && phase === LiveTurnPhase.Working && hasOutput ? activityText(activityOf(view, recipientOf)) : undefined;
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
          <WorkingTitle
            span={span}
            phase={phase}
            harnessName={harnessName ?? undefined}
            cancelling={view.cancelling}
            retrying={view.retrying ?? undefined}
            activity={activity}
            active={active}
            label={label}
          />
        </TraceLine>
      </TraceCollapsibleTrigger>
      <CollapsibleContent data-slot="work-drawer-content" className={ANIMATED_PANEL}>
        <WorkSteps stepsRef={steps} older={earlier?.before}>
          {earlier === undefined ? null : <EarlierSteps {...earlier} open={open} />}
          {children}
          {open && active ? <WorkingSpinner view={view} harnessName={harnessName} /> : null}
        </WorkSteps>
      </CollapsibleContent>
    </TraceCollapsible>
  );
}

function WorkDrawer({ drawerId, span, settledAs, label, children, earlier }: { readonly earlier?: Earlier; readonly drawerId: string; readonly span: WorkSpan; readonly settledAs: TurnStage; readonly label?: string; readonly children: ReactNode }): ReactNode {
  const open = useDrawerOpen(drawerId);
  const sticky = useStickyWorkDrawer(open);
  const status = formatTurnStatus(describeTurnStatus(span, 0, { running: false, settledAs }));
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
          <TraceTitle>{label === undefined ? null : `${label} · `}{status}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <CollapsibleContent data-slot="work-drawer-content" className={ANIMATED_PANEL}>
        <WorkSteps older={earlier?.before}>
          {earlier === undefined ? null : <EarlierSteps {...earlier} open={open} />}
          {children}
        </WorkSteps>
      </CollapsibleContent>
    </TraceCollapsible>
  );
}
function WorkingSpinner({ view, harnessName }: { readonly view: TurnView; readonly harnessName: string | null }): ReactNode {
  const status = turnSpinnerStatus(view, harnessName);
  const tone = view.phase === LiveTurnPhase.Finishing ? "text-muted-foreground" : WORKING_TONE;
  return (
    <div data-slot="turn-spinner-row" className="flex items-center gap-2 text-sm text-muted-foreground">
      <span role="status" aria-label={status.aria} data-slot="turn-spinner" className={cn("inline-flex", tone)}>
        <DotMatrix key={tone} aria-hidden="true" className="motion-reduce:invisible" pattern="helix" lattice="square" look={{ grid: 3 }} size={16} />
      </span>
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
  sessionId,
}: {
  readonly sessionId?: string;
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
  const isFolded = (index: number): boolean => foldedAt(work, index);
  const rowKey = (index: number): number => (view.paged === true ? index - nodes.length : index);
  const chunks: { readonly at: number; readonly nodes: ReactNode[] }[] = [];
  nodes.forEach((node, index) => {
    if (!isFolded(index)) return;
    const last = chunks[chunks.length - 1];
    const step = <Fragment key={rowKey(index)}>{node}</Fragment>;
    if (last !== undefined && last.at + last.nodes.length === index) last.nodes.push(step);
    else chunks.push({ at: index, nodes: [step] });
  });
  const running = working && (view.state === TurnStage.Running || view.phase === LiveTurnPhase.Finishing);
  const lastChunk = chunks[chunks.length - 1];
  const outsideAfterWork = view.parts.slice(lastChunk === undefined ? 0 : lastChunk.at + lastChunk.nodes.length).some((part) => part.kind === "user");
  if ((working && outsideAfterWork) || ((running || label !== undefined || view.older !== undefined) && chunks.length === 0)) chunks.push({ at: nodes.length, nodes: [] });
  const drawerAt = new Map<number, ReactNode>(
    chunks.map((chunk, index) => {
      const isLast = index === chunks.length - 1;
      const children = isLast ? [...chunk.nodes, tail] : chunk.nodes;
      const drawerId = `${view.turnId}:${sectionEndOf(view, work, chunk.at + chunk.nodes.length)}`;
      const earlier = index === 0 && view.older !== undefined && sessionId !== undefined ? { sessionId, turnId: view.turnId, before: view.older } : undefined;
      const drawerLabel = index === 0 ? label : undefined;
      const span = sectionSpanOf(view, chunk.at, chunk.nodes.length, index === 0, isLast);
      const drawer = working ? (
        <WorkingDrawer key={drawerId} earlier={earlier} drawerId={drawerId} view={{ ...view, parts: view.parts.slice(chunk.at, chunk.at + chunk.nodes.length) }} span={span} active={running && isLast} harnessName={harnessName} label={drawerLabel} recipientOf={recipientOf}>
          {children}
        </WorkingDrawer>
      ) : (
        <WorkDrawer key={drawerId} earlier={earlier} drawerId={drawerId} span={span} settledAs={isLast ? view.state : TurnStage.FinalAnswer} label={drawerLabel}>
          {children}
        </WorkDrawer>
      );
      return [chunk.at, drawer] as const;
    }),
  );
  return (
    <>
      {nodes.map((node, index) =>
        isFolded(index) ? (
          drawerAt.get(index) ?? null
        ) : (
          <Fragment key={`outside-${rowKey(index)}`}>{node}</Fragment>
        ),
      )}
      {drawerAt.get(nodes.length)}
    </>
  );
}
