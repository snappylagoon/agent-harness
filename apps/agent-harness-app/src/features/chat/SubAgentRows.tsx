import { ArrowUpRightIcon, BotIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { cn } from "cn";

import { Trace, TraceChevron, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import type { AssignmentResult } from "../../feed/Reducer";
import { SessionActivity, WireTurnState } from "@agent-harness/protocol";
import { taskLine } from "../sidebar/Agents";
import type { SubagentItem } from "../sidebar/Agents";
import { OpenSessionsBesideButton } from "../layout/OpenSessionsBesideButton";
import { openSubAgentOnDock } from "../layout/useDockKeys";
import { useFlag } from "../settings/Flags";
import { TOOL_ICONS } from "../kinds/KindIcons";
import { ToolIconKind, toolKindOf } from "./ToolIcons";
import { AgentAvatar } from "./AgentAvatar";
import { ActivitySpinner } from "../activity/Spinners";
import { BlockBubble } from "./MessageBubble";
import { Mark, markOf, taskOf } from "../subagents/States";
import { GroupKind, GroupLayout, RowState, SubAgentRowPrefix, agentLabel, agentRowLabel, backgroundJobGroupText, backgroundJobLabel, summaryDetails, headerText, layoutOf, reportLabel, rowStateOf, summarise, timeOfDay } from "../subagents/Rows";
import type { AgentAssignment, Member } from "../subagents/Rows";
import { useReportTurn } from "../subagents/useChildTurns";
import { useSubagentsOfRoot } from "../subagents/useSubagents";
import { useSessionActivity } from "../activity/useActivity";
import { ExecutionDetails } from "../subagents/ExecutionDetails";
import { ReplyMetadata } from "./ReplyMetadata";


export type Entry = {
  readonly key: string;
  readonly sessionId: string | null;
  readonly agentRef: string;
  readonly name?: string;
  readonly task: string;
  readonly result: AssignmentResult | null;
  /** The row state to show when no child session state is known yet (a join member that already settled). */
  readonly settled?: RowState;
};

export const entriesOfAssignments = (assignments: readonly AgentAssignment[]): Entry[] =>
  assignments.map((one) => ({ key: one.key, sessionId: one.sessionId, agentRef: one.agentRef, name: one.name, task: one.task, result: null }));

export const entriesOfResults = (results: readonly AssignmentResult[], launches: readonly AgentAssignment[] = []): Entry[] =>
  results.map(one => {
    const launch = launches.find(child => child.jobId === one.job_id || child.sessionId === one.session_id);
    return { key: one.job_id, sessionId: one.session_id ?? launch?.sessionId ?? null, agentRef: launch?.agentRef ?? one.tool ?? "", name: launch?.name, task: "", result: one };
  });

const REPORT_STATES: Readonly<Record<AssignmentResult["status"], RowState>> = { done: RowState.Done, failed: RowState.Failed, stopped: RowState.Failed, budget: RowState.Failed, lost: RowState.Failed };

function stateOf(entry: Entry, item: SubagentItem | undefined): { readonly state: RowState; readonly mark: Mark } {
  if (entry.result !== null) {
    const state = REPORT_STATES[entry.result.status];
    return { state, mark: state === RowState.Done ? Mark.Check : Mark.Cross };
  }
  if (item !== undefined) {
    if (item.turnState === WireTurnState.Pending && item.startedAt == null && item.pendingApprovals === 0) {
      return { state: RowState.Queued, mark: Mark.Clock };
    }
    const mark = markOf({ state: item.agentState, cause: item.agentStateCause });
    return { state: rowStateOf(mark), mark };
  }
  if (entry.settled !== undefined) {
    return { state: entry.settled, mark: entry.settled === RowState.Done ? Mark.Check : Mark.Cross };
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

function titleOf(entry: Entry, item: SubagentItem | undefined): string {
  return item === undefined ? taskLine(entry.task) : item.title !== null && item.title !== "" ? taskOf(item) : taskLine(item.task);
}

function ReportBody({ report, agentRef, name, open }: { readonly name?: string; readonly report: AssignmentResult; readonly agentRef: string; readonly open: boolean }): ReactNode {
  const turn = useReportTurn(report, open);
  return (
    <>
      <BlockBubble text={report.text || "No output"} meta={[]} clampKey={`${report.job_id}:output`} />
      {turn?.endedAt == null ? null : <ReplyMetadata
        slot="subagent-detail"
        label={name ?? agentLabel(agentRef)}
        address={turn.model}
        totalTokens={turn.inputTokens + turn.outputTokens}
        endedAt={turn.endedAt}
        elapsedMs={turn.durationMs}
      />}
    </>
  );
}

export const Phases = { Starting: "starting", Started: "started", Message: "message", Question: "question" } as const;
export type Phase = (typeof Phases)[keyof typeof Phases];

function OpenChat({ sessionId }: { readonly sessionId: string }): ReactNode {
  return (
    <button type="button" data-slot="subagent-open-chat" aria-label="Open subagent chat" title="Open subagent chat" onClick={() => openSubAgentOnDock(sessionId)} className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
      <ArrowUpRightIcon aria-hidden className="size-3.5" />
    </button>
  );
}

const isToolJobResult = (result: AssignmentResult | null): result is AssignmentResult & { readonly tool: string } =>
  result !== null && result.session_id === null && typeof result.tool === "string" && result.tool.trim() !== "";

function RowTrigger({ agentRef, toolName, mark, title, label, phase, working, activity, open, onToggle }: { readonly agentRef: string; readonly toolName: string | null; readonly mark: Mark; readonly title: string; readonly label: string; readonly phase: Phase; readonly working: boolean; readonly activity?: SessionActivity; readonly open: boolean; readonly onToggle: () => void }): ReactNode {
  const iconKind = toolName === null ? null : (mark === Mark.Cross ? ToolIconKind.Alert : toolKindOf(toolName));
  const Icon = iconKind === null ? null : TOOL_ICONS[iconKind];
  return (
    <TraceCollapsibleTrigger data-slot={phase === Phases.Message ? "subagent-report-trigger" : "subagent-trigger"} aria-label={label} aria-expanded={open} title={title} onClick={onToggle} chevron="after-title" className="min-w-0 flex-1">
      <TraceLine data-phase={phase} status={working ? "running" : (toolName !== null && mark === Mark.Cross ? "error" : undefined)}>
        {Icon !== null && iconKind !== null
          ? <TraceIcon data-tool-icon={iconKind}><Icon /></TraceIcon>
          : <AgentAvatar agentRef={agentRef} mark={mark} activity={activity} />}
        <TraceTitle>{label}</TraceTitle>
        <TraceChevron />
      </TraceLine>
    </TraceCollapsibleTrigger>
  );
}

function ChildRow({ entry, item, open, setOpen, merged, details, activity }: { readonly entry: Entry; readonly item: SubagentItem | undefined; readonly open: boolean; readonly setOpen: (open: boolean) => void; readonly merged: boolean; readonly details?: ReactNode; readonly activity?: SessionActivity }): ReactNode {
  const dock = useFlag("dockEnabled");
  const { state, mark } = stateOf(entry, item);
  const title = titleOf(entry, item);
  const agentRef = item?.agentRef ?? entry.agentRef;
  const result = entry.result;
  const toolJob = isToolJobResult(result);
  const toolName = toolJob ? result.tool : null;
  const working = state === RowState.Working;
  const toggle = (): void => setOpen(!open);
  const phase = result !== null ? Phases.Message : working ? Phases.Starting : Phases.Started;
  const name = item?.labels?.subagent_name ?? entry.name;
  const prefix = state === RowState.Queued ? SubAgentRowPrefix.Queued : working ? SubAgentRowPrefix.Starting : SubAgentRowPrefix.Started;
  const label = toolName !== null
    ? backgroundJobLabel(toolName)
    : result !== null
      ? reportLabel(agentRef, name)
      : agentRowLabel(prefix, agentRef, name);
  return (
    <Trace data-slot="subagent-row" data-state={state} data-merged={merged ? "true" : undefined} data-session={entry.sessionId ?? undefined} data-kind={phase}>
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <div className="flex w-full min-w-0 items-center gap-1 text-sm text-muted-foreground">
          <RowTrigger agentRef={agentRef} toolName={toolName} mark={mark} title={title} label={label} phase={phase} working={working} activity={state === RowState.Queued ? undefined : activity} open={open} onToggle={toggle} />
          {entry.sessionId === null ? null : <OpenChat sessionId={entry.sessionId} />}
          {dock && entry.sessionId !== null ? <OpenSessionsBesideButton name={title === "" ? "subagent" : title} sessionIds={[entry.sessionId]} /> : null}
          {result !== null ? null : <span data-slot="subagent-time" className="w-16 shrink-0 text-right text-xs tabular-nums">{timeOfDay(item?.startedAt ?? null)}</span>}
        </div>
        <TraceCollapsibleContent className="flex flex-col gap-2">
          {toolJob ? null : <ExecutionDetails execution={item} />}
          {result !== null
            ? <ReportBody name={name} report={result} agentRef={agentRef} open={open} />
            : details}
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

export function SubAgentGroup({ kind, entries, sessionId, launch, grouped = false }: {
  readonly entries: readonly Entry[];
  readonly sessionId: string;
  /** Always show the group header, also for one entry (a Council group). */
  readonly grouped?: boolean;
} & (
  | { readonly kind: typeof GroupKind.KickedOff; readonly launch?: LaunchDisclosure }
  | { readonly kind: typeof GroupKind.Reported; readonly launch?: undefined }
)): ReactNode {
  const subagents = useSubagentsOfRoot(sessionId === "" ? null : sessionId).query.data ?? [];
  const activity = useSessionActivity();
  const items = new Map<string, SubagentItem>(subagents.map((one) => [one.id, one]));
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
  const layout = grouped && entries.length > 0 ? GroupLayout.Drawer : layoutOf(kind, entries.length);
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
      activity={entry.sessionId === null ? undefined : activity.get(entry.sessionId)}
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
  const allToolJobs = kind === GroupKind.Reported && entries.every((entry) => isToolJobResult(entry.result));
  const GroupIcon = allToolJobs ? TOOL_ICONS[ToolIconKind.Shell] : BotIcon;
  const header = (
    <TraceCollapsibleTrigger title={summaryDetails(summary)} chevron="after-title">
      <TraceLine status={running ? "running" : undefined}>
        {running ? <ActivitySpinner activity={SessionActivity.Background} /> : <GroupIcon aria-hidden className="size-4 shrink-0" />}
        <TraceTitle>{allToolJobs ? backgroundJobGroupText(summary) : headerText(kind, summary)}</TraceTitle>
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
