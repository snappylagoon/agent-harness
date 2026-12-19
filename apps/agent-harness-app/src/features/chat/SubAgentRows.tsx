import { useQuery } from "@tanstack/react-query";
import { ArrowUpRightIcon, BotIcon, ChevronRightIcon, Columns2Icon, SparkleIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { cn } from "cn";

import { Trace, TraceChevron, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle } from "@/components/ui/trace";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { DelegateResult } from "../../feed/Reducer";
import { viewOfTranscript } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";
import { taskLine } from "../sidebar/Agents";
import type { DelegateItem } from "../sidebar/Agents";
import { AiIcon } from "../models/AiIcon";
import { AiIconScope } from "../models/AiIcons";
import { useOfferings } from "../models/Offerings";
import { MAX_GRID_CELLS, skippedMessage } from "../layout/SplitGrid";
import { openSessionsBeside } from "../layout/useDockKeys";
import { notifyInfo } from "../../lib/Toast";
import { openSession } from "../sessions/BackButton";
import { useFlag } from "../settings/Flags";
import { AgentAvatar } from "./AgentAvatar";
import { BlockBubble } from "./MessageBubble";
import { Mark, labelOf, markOf, taskOf } from "../subagents/States";
import { GroupKind, GroupLayout, RowState, SubAgentRowPrefix, agentLabel, agentRowLabel, subAgentActivity, summaryDetails, detailLine, finalMessage, formatElapsed, headerText, layoutOf, reportLabel, rowStateOf, summarise, timeOfDay } from "../subagents/Rows";
import type { Delegation, Member } from "../subagents/Rows";
import { useDelegatesOfRoot } from "../subagents/useDelegates";
import { chipGroups, entryOf, shortName } from "./Models";

// A delegation in the chat, drawn as a tool row (docs/APP.md, "Sub-agent rows"): one header for the sub-agents a lead started in a turn (or that came back
// to it), then one expandable row per sub-agent. The rows are the chat's own `Trace` pieces, so they look and open like a tool call; the new parts are the
// sub-agent icon, the live state marker, and the counts, elapsed time and tokens of the header, which come from `sessions.delegates` (`DelegateItem`).

/** One sub-agent row: what the lead's call or the result block says, joined to the delegate's record by its session. */
export type Entry = {
  readonly key: string;
  readonly sessionId: string | null;
  readonly agentRef: string;
  /** The task the lead gave it, when its call is known. */
  readonly task: string;
  /** The result block that came back, when there is one. */
  readonly result: DelegateResult | null;
};

export const entriesOfDelegations = (delegations: readonly Delegation[]): Entry[] =>
  delegations.map((one) => ({ key: one.callId, sessionId: one.sessionId, agentRef: one.agentRef, task: one.task, result: null }));

export const entriesOfResults = (results: readonly DelegateResult[]): Entry[] =>
  results.map((one) => ({ key: one.job_id, sessionId: one.session_id, agentRef: "", task: "", result: one }));

const OPEN_STATES: Readonly<Record<DelegateResult["status"], RowState>> = { done: RowState.Done, failed: RowState.Failed, stopped: RowState.Failed, budget: RowState.Failed, lost: RowState.Failed };

/** The state of a row: the delegate's own, else what its result said, else still going. */
function stateOf(entry: Entry, item: DelegateItem | undefined): { readonly state: RowState; readonly mark: Mark } {
  if (item !== undefined) {
    const mark = markOf({ state: item.agentState, cause: item.agentStateCause });
    return { state: rowStateOf(mark), mark };
  }
  const state = entry.result === null ? RowState.Working : OPEN_STATES[entry.result.status];
  return { state, mark: state === RowState.Working ? Mark.Spinner : state === RowState.Done ? Mark.Check : Mark.Cross };
}

/** Ticks once a second while `active`, so the elapsed time of a running group moves. */
function useNow(active: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** The turns of a sub-agent's own session, read when its row is open and re-read slowly while it works (the bus has no tool event; a turn event refreshes it sooner). */
export const CHILD_POLL_MS = 10_000;
function useChildTurns(sessionId: string | null, open: boolean, working: boolean): TurnView[] {
  const client = useClient();
  const query = useQuery({
    queryKey: keys.sessions.transcript(sessionId ?? "", null),
    queryFn: () => client.sessions.transcript({ sessionId: sessionId as string }),
    enabled: open && sessionId !== null,
    refetchInterval: working ? CHILD_POLL_MS : false,
    retry: false,
  });
  return useMemo(() => (query.data?.items ?? []).map(viewOfTranscript), [query.data]);
}

function useModelName(address: string | null): string | null {
  const offerings = useOfferings();
  const entries = useMemo(() => (offerings.data ?? []).map(entryOf), [offerings.data]);
  return useMemo(() => {
    if (address === null) {
      return null;
    }
    const entry = entries.find((one) => one.address === address);
    return entry === undefined ? (address.split(":").at(-1) ?? address) : shortName(entry, chipGroups(entries).find((one) => one.id === entry.groupId));
  }, [address, entries]);
}

/** With the dock on: open sessions as panes beside the lead. */
function OpenBeside({ name, sessionIds }: { readonly name: string; readonly sessionIds: readonly string[] }): ReactNode {
  const left = skippedMessage(Math.max(0, new Set(sessionIds).size - MAX_GRID_CELLS));
  const open = (): void => {
    if (left !== null) {
      notifyInfo(left);
    }
    openSessionsBeside(sessionIds);
  };
  return (
    <button type="button" aria-label={`Open ${name} beside the lead`} title={left === null ? "Open beside the lead" : `Open beside the lead (the first ${MAX_GRID_CELLS} only)`} onClick={open} className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
      <Columns2Icon aria-hidden className="size-3.5" />
    </button>
  );
}

function Card({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <div data-slot="subagent-card" className="flex flex-col gap-1 rounded-lg bg-muted/60 px-3 py-2 text-sm">
      {children}
    </div>
  );
}

/** The task title of a row: the delegate's own, else the first line of the task the lead gave. */
function titleOf(entry: Entry, item: DelegateItem | undefined): string {
  return item === undefined ? taskLine(entry.task) : item.title !== null && item.title !== "" ? taskOf(item) : taskLine(item.task);
}

function ChildBody({ entry, item, state, open }: { readonly entry: Entry; readonly item: DelegateItem | undefined; readonly state: RowState; readonly open: boolean }): ReactNode {
  const turns = useChildTurns(entry.sessionId, open, state === RowState.Working);
  const address = turns.at(-1)?.model ?? null;
  const model = useModelName(address);
  const mark = address === null ? null : <AiIcon modelId={address} scope={AiIconScope.Lab} className="size-3.5" fallback={<SparkleIcon aria-hidden data-ai-default className="size-3.5" />} />;
  const working = state === RowState.Working;
  const detail = detailLine({ agent: item?.agentRef ?? entry.agentRef, model, tokens: item?.totalTokens ?? 0 });
  // a sub-agent that ended badly may have said nothing: then the words of its state (Failed, Timed out, Canceled) are what there is
  const nothing = state === RowState.Failed && item !== undefined ? labelOf({ state: item.agentState, cause: item.agentStateCause }) : "No output";
  const output = entry.result !== null ? entry.result.text : finalMessage(turns) || (turns.at(-1)?.error ?? "");
  const took = item?.endedAt != null && item.startedAt != null ? Date.parse(item.endedAt) - Date.parse(item.startedAt) : null;
  if (working) {
    return (
      <Card>
        <span data-slot="subagent-current-tool" className="font-medium text-foreground">{subAgentActivity(turns)}</span>
        <span data-slot="subagent-detail" className="flex items-center gap-1.5 text-xs text-muted-foreground">{mark}{detail}</span>
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {/* The output alone, in its left bubble with no header line above it: the trigger (or the row's title) already names the agent. Clamped as before ("Show full message", and the scroll box of `EXPANDED_MAX_HEIGHT` when expanded). */}
      <BlockBubble variant={state === RowState.Failed ? "destructive" : "muted"} text={output === "" ? nothing : output} meta={[]} clampKey={`${entry.key}:output`} />
      <span data-slot="subagent-detail" className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {mark}{[detail, item?.endedAt == null ? "" : `Ended ${timeOfDay(item.endedAt)}`, took === null || Number.isNaN(took) ? "" : formatElapsed(took)].filter((part) => part !== "").join(" · ")}
      </span>
    </div>
  );
}

/** The phases of a sub-agent row, each with its own accent on the row line: Starting (amber, the working line shimmers), Started (neutral), Message (sky) and Question (violet). It is what tells a starting call, a question and a message apart at a glance, not only the words. */
export const Phases = { Starting: "starting", Started: "started", Message: "message", Question: "question" } as const;
export type Phase = (typeof Phases)[keyof typeof Phases];

const PHASE_ACCENT: Readonly<Record<Phase, string>> = {
  starting: "text-amber-700 dark:text-amber-400 [&_[data-slot=trace-title]]:font-medium",
  started: "",
  message: "text-sky-700 dark:text-sky-400 [&_[data-slot=trace-title]]:font-medium",
  question: "text-violet-700 dark:text-violet-400 [&_[data-slot=trace-title]]:font-medium",
};

/** A TraceLine with its row's phase accent (`data-phase` for styling and tests). */
function PhasedLine({ phase, ...props }: React.ComponentProps<typeof TraceLine> & { readonly phase: Phase }): ReactNode {
  return <TraceLine data-phase={phase} className={PHASE_ACCENT[phase]} {...props} />;
}

/** The Open sub-agent chat control of a row with a session: a real button next to the trigger (Tab reaches it, a click on it does not toggle the row). */
function OpenChat({ sessionId }: { readonly sessionId: string }): ReactNode {
  return (
    <button type="button" data-slot="subagent-open-chat" aria-label="Open sub-agent chat" title="Open sub-agent chat" onClick={() => openSession(sessionId)} className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
      <ArrowUpRightIcon aria-hidden className="size-3.5" />
    </button>
  );
}

/** A sub-agent row's trigger (a started or working child, or a report): the avatar, its label ("Starting <Agent>" or "Started <Agent>" for a child, "Message from <Agent>" for a report) and the chevron right after the label. The whole trigger is the button that opens and closes the row; the Open sub-agent chat button sits beside it, on the same line (the edge icon). */
function RowTrigger({ agentRef, mark, failed, title, label, phase, working, open, onToggle }: { readonly agentRef: string; readonly mark: Mark; readonly failed: boolean; readonly title: string; readonly label: string; readonly phase: Phase; readonly working: boolean; readonly open: boolean; readonly onToggle: () => void }): ReactNode {
  return (
    <TraceCollapsibleTrigger data-slot={phase === Phases.Message ? "subagent-report-trigger" : "subagent-trigger"} aria-label={label} aria-expanded={open} title={title} onClick={onToggle} chevron="after-title" className="min-w-0 flex-1">
      <PhasedLine phase={phase} status={working ? "running" : undefined}>
        <AgentAvatar agentRef={agentRef} mark={mark} failed={failed} />
        <TraceTitle>{label}</TraceTitle>
        <TraceChevron />
      </PhasedLine>
    </TraceCollapsibleTrigger>
  );
}

/** The sub-agent row's header: its trigger (phase accent, label, the chevron right after the label), the Open sub-agent chat button as the row's edge icon when the row has a session, then the time of day. With the dock on the Open beside button follows. */
function ChildRow({ entry, item, open, setOpen, merged }: { readonly entry: Entry; readonly item: DelegateItem | undefined; readonly open: boolean; readonly setOpen: (open: boolean) => void; /** A lone reporter: its header is the trigger `Message from <Agent>` instead of the task title. */ readonly merged: boolean }): ReactNode {
  const dock = useFlag("dockEnabled");
  const { state, mark } = stateOf(entry, item);
  const title = titleOf(entry, item);
  const agentRef = item?.agentRef ?? entry.agentRef;
  const working = state === RowState.Working;
  const toggle = (): void => setOpen(!open);
  // a report with no results (an opening result row with nothing in it) is still a Message; a lone report is the merged row
  const phase = merged ? Phases.Message : working ? Phases.Starting : Phases.Started;
  const label = merged ? reportLabel(agentRef) : agentRowLabel(working ? SubAgentRowPrefix.Starting : SubAgentRowPrefix.Started, agentRef);
  return (
    <Trace data-slot="subagent-row" data-state={state} data-merged={merged ? "true" : undefined} data-session={entry.sessionId ?? undefined} data-kind={merged ? "message" : working ? "starting" : "started"}>
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <div className="flex w-full min-w-0 items-center gap-1 text-sm text-muted-foreground">
          <RowTrigger agentRef={agentRef} mark={mark} failed={state === RowState.Failed} title={title} label={label} phase={phase} working={working} open={open} onToggle={toggle} />
          {entry.sessionId === null ? null : <OpenChat sessionId={entry.sessionId} />}
          {dock && entry.sessionId !== null ? <OpenBeside name={title === "" ? "sub-agent" : title} sessionIds={[entry.sessionId]} /> : null}
          <span data-slot="subagent-time" className="w-16 shrink-0 text-right text-xs tabular-nums">{timeOfDay(item?.startedAt ?? null)}</span>
        </div>
        <TraceCollapsibleContent className="flex flex-col gap-2">
          <ChildBody entry={entry} item={item} state={state} open={open} />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}


/** The group header and its rows: the sub-agents of one turn, started (`KickedOff`) or reported back (`Reported`). */
export function SubAgentGroup({ kind, entries, sessionId }: { readonly kind: GroupKind; readonly entries: readonly Entry[]; readonly sessionId: string }): ReactNode {
  const delegates = useDelegatesOfRoot(sessionId === "" ? null : sessionId).query.data ?? [];
  const items = new Map<string, DelegateItem>(delegates.map((one) => [one.id, one]));
  const states = entries.map((entry) => ({ entry, item: entry.sessionId === null ? undefined : items.get(entry.sessionId) }));
  const members: Member[] = states.map(({ entry, item }) => ({ state: stateOf(entry, item).state, span: item?.startedAt == null ? null : { startedAt: item.startedAt, endedAt: item.endedAt ?? null }, tokens: item?.totalTokens ?? 0 }));
  const running = members.some((one) => one.state === RowState.Working);
  const summary = summarise(members, useNow(running));
  const dock = useFlag("dockEnabled");
  // which rows are open lives here, not in each row, so a lone row that becomes one of two keeps its state
  const [opened, setOpened] = useState<Readonly<Record<string, boolean>>>({});
  const layout = layoutOf(kind, entries.length);
  const row = ({ entry, item }: (typeof states)[number], merged = false): ReactNode => (
    <ChildRow
      key={entry.key}
      entry={entry}
      item={item}
      // the merged trigger of a lone reporter is open, as the reported group has always been
      open={opened[entry.key] ?? merged}
      setOpen={(open) => setOpened((now) => ({ ...now, [entry.key]: open }))}
      merged={merged}
    />
  );
  const ids = entries.flatMap((entry) => (entry.sessionId === null ? [] : [entry.sessionId]));
  if (entries.length === 0) {
    return null;
  }
  if (layout === GroupLayout.Row) {
    return <>{states.map((one) => row(one))}</>;
  }
  if (layout === GroupLayout.Single) {
    return row(states[0] as (typeof states)[number], true);
  }
  const header = (
    <TraceCollapsibleTrigger title={summaryDetails(summary)} chevron="after-title">
      <TraceLine status={running ? "running" : undefined}>
        <BotIcon aria-hidden className="size-4 shrink-0" />
        <TraceTitle>{headerText(kind, summary)}</TraceTitle>
        <TraceChevron />
      </TraceLine>
    </TraceCollapsibleTrigger>
  );
  return (
    <Trace data-slot="subagent-group" data-kind={kind}>
      <TraceCollapsible defaultOpen={kind === GroupKind.Reported}>
        {dock && ids.length > 0 ? (
          <div className="flex items-center gap-1">
            <div className="min-w-0 flex-1">{header}</div>
            <OpenBeside name={`${ids.length} subagents`} sessionIds={ids} />
          </div>
        ) : (
          header
        )}
        <TraceCollapsibleContent className="flex flex-col gap-2">
          {states.map((one) => row(one))}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
