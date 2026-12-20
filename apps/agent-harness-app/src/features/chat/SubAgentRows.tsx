import { ArrowUpRightIcon, BotIcon, ChevronRightIcon, SparkleIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { cn } from "cn";

import { Trace, TraceChevron, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle } from "@/components/ui/trace";
import type { DelegateResult } from "../../feed/Reducer";
import { taskLine } from "../sidebar/Agents";
import type { DelegateItem } from "../sidebar/Agents";
import { AiIcon } from "../models/AiIcon";
import { AiIconScope } from "../models/AiIcons";
import { useOfferings } from "../models/Offerings";
import { OpenSessionsBesideButton } from "../layout/OpenSessionsBesideButton";
import { openSubAgentOnDock } from "../layout/useDockKeys";
import { useFlag } from "../settings/Flags";
import { AgentAvatar } from "./AgentAvatar";
import { BlockBubble } from "./MessageBubble";
import { Mark, labelOf, markOf, taskOf } from "../subagents/States";
import { GroupKind, GroupLayout, RowState, SubAgentRowPrefix, agentLabel, agentRowLabel, subAgentActivity, summaryDetails, detailLine, finalMessage, formatElapsed, headerText, layoutOf, reportLabel, rowStateOf, summarise, timeOfDay } from "../subagents/Rows";
import type { Delegation, Member } from "../subagents/Rows";
import { useChildTurns, useReportTurn } from "../subagents/useChildTurns";
import { useDelegatesOfRoot } from "../subagents/useDelegates";
import { chipGroups, entryOf, shortName } from "./Models";


export type Entry = {
  readonly key: string;
  readonly sessionId: string | null;
  readonly agentRef: string;
  readonly task: string;
  readonly result: DelegateResult | null;
};

export const entriesOfDelegations = (delegations: readonly Delegation[]): Entry[] =>
  delegations.map((one) => ({ key: one.callId, sessionId: one.sessionId, agentRef: one.agentRef, task: one.task, result: null }));

export const entriesOfResults = (results: readonly DelegateResult[]): Entry[] =>
  results.map((one) => ({ key: one.job_id, sessionId: one.session_id, agentRef: "", task: "", result: one }));

const REPORT_STATES: Readonly<Record<DelegateResult["status"], RowState>> = { done: RowState.Done, failed: RowState.Failed, stopped: RowState.Failed, budget: RowState.Failed, lost: RowState.Failed };

function stateOf(entry: Entry, item: DelegateItem | undefined): { readonly state: RowState; readonly mark: Mark } {
  if (entry.result !== null) {
    const state = REPORT_STATES[entry.result.status];
    return { state, mark: state === RowState.Done ? Mark.Check : Mark.Cross };
  }
  if (item !== undefined) {
    const mark = markOf({ state: item.agentState, cause: item.agentStateCause });
    return { state: rowStateOf(mark), mark };
  }
  return { state: RowState.Working, mark: Mark.Spinner };
}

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

function Card({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <div data-slot="subagent-card" className="flex flex-col gap-1 rounded-lg bg-muted/60 px-3 py-2 text-sm">
      {children}
    </div>
  );
}

function titleOf(entry: Entry, item: DelegateItem | undefined): string {
  return item === undefined ? taskLine(entry.task) : item.title !== null && item.title !== "" ? taskOf(item) : taskLine(item.task);
}

function AgentRunDetail({ agentRef, address, tokens, endedAt = null, elapsedMs = null }: { readonly agentRef: string; readonly address: string | null; readonly tokens: number; readonly endedAt?: string | null; readonly elapsedMs?: number | null }): ReactNode {
  const model = useModelName(address);
  const mark = address === null ? null : <AiIcon modelId={address} scope={AiIconScope.Lab} className="size-3.5" fallback={<SparkleIcon aria-hidden data-ai-default className="size-3.5" />} />;
  const detail = detailLine({ agent: agentRef, model, tokens });
  return (
    <span data-slot="subagent-detail" className="flex items-center gap-1.5 text-xs text-muted-foreground">
      {mark}{[detail, endedAt === null ? "" : `Ended ${timeOfDay(endedAt)}`, elapsedMs === null || Number.isNaN(elapsedMs) ? "" : formatElapsed(elapsedMs)].filter((part) => part !== "").join(" · ")}
    </span>
  );
}

function ChildBody({ entry, item, state, open }: { readonly entry: Entry; readonly item: DelegateItem | undefined; readonly state: RowState; readonly open: boolean }): ReactNode {
  const turns = useChildTurns(entry.sessionId, open, state === RowState.Working);
  const address = turns.at(-1)?.model ?? null;
  const working = state === RowState.Working;
  const agentRef = item?.agentRef ?? entry.agentRef;
  const tokens = item?.totalTokens ?? 0;
  const nothing = state === RowState.Failed && item !== undefined ? labelOf({ state: item.agentState, cause: item.agentStateCause }) : "No output";
  const output = finalMessage(turns) || (turns.at(-1)?.error ?? "");
  const took = item?.endedAt != null && item.startedAt != null ? Date.parse(item.endedAt) - Date.parse(item.startedAt) : null;
  if (working) {
    return (
      <Card>
        <span data-slot="subagent-current-tool" className="font-medium text-foreground">{subAgentActivity(turns)}</span>
        <AgentRunDetail agentRef={agentRef} address={address} tokens={tokens} />
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      { }
      <BlockBubble text={output === "" ? nothing : output} meta={[]} clampKey={`${entry.key}:output`} />
      <AgentRunDetail agentRef={agentRef} address={address} tokens={tokens} endedAt={item?.endedAt} elapsedMs={took} />
    </div>
  );
}

function ReportBody({ report, agentRef, open }: { readonly report: DelegateResult; readonly agentRef: string; readonly open: boolean }): ReactNode {
  const turn = useReportTurn(report, open);
  return (
    <>
      <BlockBubble text={report.text || "No output"} meta={[]} clampKey={`${report.job_id}:output`} />
      {turn?.endedAt == null ? null : <AgentRunDetail agentRef={agentRef} address={turn.model} tokens={turn.inputTokens + turn.outputTokens} endedAt={turn.endedAt} elapsedMs={turn.durationMs} />}
    </>
  );
}

export const Phases = { Starting: "starting", Started: "started", Message: "message", Question: "question" } as const;
export type Phase = (typeof Phases)[keyof typeof Phases];

function OpenChat({ sessionId }: { readonly sessionId: string }): ReactNode {
  return (
    <button type="button" data-slot="subagent-open-chat" aria-label="Open sub-agent chat" title="Open sub-agent chat" onClick={() => openSubAgentOnDock(sessionId)} className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
      <ArrowUpRightIcon aria-hidden className="size-3.5" />
    </button>
  );
}

function RowTrigger({ agentRef, mark, title, label, phase, working, open, onToggle }: { readonly agentRef: string; readonly mark: Mark; readonly title: string; readonly label: string; readonly phase: Phase; readonly working: boolean; readonly open: boolean; readonly onToggle: () => void }): ReactNode {
  return (
    <TraceCollapsibleTrigger data-slot={phase === Phases.Message ? "subagent-report-trigger" : "subagent-trigger"} aria-label={label} aria-expanded={open} title={title} onClick={onToggle} chevron="after-title" className="min-w-0 flex-1">
      <TraceLine data-phase={phase} status={working ? "running" : undefined}>
        <AgentAvatar agentRef={agentRef} mark={mark} />
        <TraceTitle>{label}</TraceTitle>
        <TraceChevron />
      </TraceLine>
    </TraceCollapsibleTrigger>
  );
}

function ChildRow({ entry, item, open, setOpen, merged, details }: { readonly entry: Entry; readonly item: DelegateItem | undefined; readonly open: boolean; readonly setOpen: (open: boolean) => void;  readonly merged: boolean; readonly details?: ReactNode }): ReactNode {
  const dock = useFlag("dockEnabled");
  const { state, mark } = stateOf(entry, item);
  const title = titleOf(entry, item);
  const agentRef = item?.agentRef ?? entry.agentRef;
  const result = entry.result;
  const working = state === RowState.Working;
  const toggle = (): void => setOpen(!open);
  const phase = result !== null ? Phases.Message : working ? Phases.Starting : Phases.Started;
  const label = result !== null ? reportLabel(agentRef) : agentRowLabel(working ? SubAgentRowPrefix.Starting : SubAgentRowPrefix.Started, agentRef);
  return (
    <Trace data-slot="subagent-row" data-state={state} data-merged={merged ? "true" : undefined} data-session={entry.sessionId ?? undefined} data-kind={phase}>
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <div className="flex w-full min-w-0 items-center gap-1 text-sm text-muted-foreground">
          <RowTrigger agentRef={agentRef} mark={mark} title={title} label={label} phase={phase} working={working} open={open} onToggle={toggle} />
          {entry.sessionId === null ? null : <OpenChat sessionId={entry.sessionId} />}
          {dock && entry.sessionId !== null ? <OpenSessionsBesideButton name={title === "" ? "sub-agent" : title} sessionIds={[entry.sessionId]} /> : null}
          {result !== null ? null : <span data-slot="subagent-time" className="w-16 shrink-0 text-right text-xs tabular-nums">{timeOfDay(item?.startedAt ?? null)}</span>}
        </div>
        <TraceCollapsibleContent className="flex flex-col gap-2">
          {result !== null
            ? <ReportBody report={result} agentRef={agentRef} open={open} />
            : <ChildBody entry={entry} item={item} state={state} open={open} />}
          {details}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}


type LaunchDisclosure = {
  readonly opened: Readonly<Record<string, boolean>>;
  readonly setOpen: (callId: string, open: boolean) => void;
  readonly details: (callId: string) => ReactNode;
  readonly groupOpen: boolean | undefined;
  readonly setGroupOpen: (open: boolean) => void;
};

export function SubAgentGroup({ kind, entries, sessionId, launch }: {
  readonly entries: readonly Entry[];
  readonly sessionId: string;
} & (
  | { readonly kind: typeof GroupKind.KickedOff; readonly launch: LaunchDisclosure }
  | { readonly kind: typeof GroupKind.Reported; readonly launch?: undefined }
)): ReactNode {
  const delegates = useDelegatesOfRoot(sessionId === "" ? null : sessionId).query.data ?? [];
  const items = new Map<string, DelegateItem>(delegates.map((one) => [one.id, one]));
  const states = entries.map((entry) => ({ entry, item: entry.sessionId === null ? undefined : items.get(entry.sessionId) }));
  const members: Member[] = states.map(({ entry, item }) => ({
    state: stateOf(entry, item).state,
    span: entry.result !== null || item?.startedAt == null ? null : { startedAt: item.startedAt, endedAt: item.endedAt ?? null },
    tokens: entry.result === null ? item?.totalTokens ?? 0 : 0,
  }));
  const running = members.some((one) => one.state === RowState.Working);
  const summary = summarise(members, useNow(running));
  const dock = useFlag("dockEnabled");
  const [openedReports, setOpenedReports] = useState<Readonly<Record<string, boolean>>>({});
  const [reportGroupOpen, setReportGroupOpen] = useState(true);
  const layout = layoutOf(kind, entries.length);
  const row = ({ entry, item }: (typeof states)[number], merged = false): ReactNode => (
    <ChildRow
      key={entry.key}
      entry={entry}
      item={item}
      open={launch === undefined ? openedReports[entry.key] ?? merged : launch.opened[entry.key] ?? false}
      setOpen={(open) => {
        if (launch === undefined) setOpenedReports((now) => ({ ...now, [entry.key]: open }));
        else launch.setOpen(entry.key, open);
      }}
      merged={merged}
      details={launch?.details(entry.key)}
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
  const groupOpen = launch === undefined ? reportGroupOpen : launch.groupOpen ?? entries.some(({ key }) => launch.opened[key]);
  return (
    <Trace data-slot="subagent-group" data-kind={kind}>
      <TraceCollapsible open={groupOpen} onOpenChange={launch?.setGroupOpen ?? setReportGroupOpen}>
        {dock && ids.length > 0 ? (
          <div className="flex items-center gap-1">
            <div className="min-w-0 flex-1">{header}</div>
            <OpenSessionsBesideButton name={`${ids.length} subagents`} sessionIds={ids} />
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
