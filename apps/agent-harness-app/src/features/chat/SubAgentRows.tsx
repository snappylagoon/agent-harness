import { useQuery } from "@tanstack/react-query";
import { ArrowUpRightIcon, BotIcon, ChevronRightIcon, Columns2Icon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle } from "@/components/ui/trace";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { DelegateResult } from "../../feed/Reducer";
import { viewOfTranscript } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";
import { taskLine } from "../sidebar/Agents";
import type { DelegateItem } from "../sidebar/Agents";
import { useOfferings } from "../models/Offerings";
import { MAX_GRID_CELLS, skippedMessage } from "../layout/SplitGrid";
import { openSessionsBeside } from "../layout/useDockKeys";
import { notifyInfo } from "../../lib/Toast";
import { openSession } from "../sessions/BackButton";
import { useFlag } from "../settings/Flags";
import { agentIconOf, ROLE_ICON, AgentRole } from "../layout/TabIcons";
import { BlockBubble } from "./MessageBubble";
import { MarkIcon } from "../subagents/StateBadge";
import { Mark, labelOf, markOf, taskOf } from "../subagents/States";
import { GroupKind, GroupLayout, RowState, currentTool, detailLine, finalMessage, formatElapsed, headerText, layoutOf, rowStateOf, summarise, timeOfDay } from "../subagents/Rows";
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

/** The turns of a sub-agent's own session, read when its row is open and re-read every few seconds while it works (the bus has no tool event). */
export const CHILD_POLL_MS = 3000;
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

function ChildBody({ entry, item, state, open }: { readonly entry: Entry; readonly item: DelegateItem | undefined; readonly state: RowState; readonly open: boolean }): ReactNode {
  const turns = useChildTurns(entry.sessionId, open, state === RowState.Working);
  const model = useModelName(turns.at(-1)?.model ?? null);
  const working = state === RowState.Working;
  const detail = detailLine({ agent: item?.agentRef ?? entry.agentRef, model, tokens: item?.totalTokens ?? 0 });
  const prompt = entry.task !== "" ? entry.task : (turns[0]?.userText ?? "");
  // a sub-agent that ended badly may have said nothing: then the words of its state (Failed, Timed out, Canceled) are what there is
  const nothing = state === RowState.Failed && item !== undefined ? labelOf({ state: item.agentState, cause: item.agentStateCause }) : "No output";
  const output = entry.result !== null ? entry.result.text : finalMessage(turns) || (turns.at(-1)?.error ?? "");
  const took = item?.endedAt != null && item.startedAt != null ? Date.parse(item.endedAt) - Date.parse(item.startedAt) : null;
  if (working) {
    return (
      <Card>
        <span data-slot="subagent-current-tool" className="font-medium text-foreground">{currentTool(turns) ?? "Starting"}</span>
        <span data-slot="subagent-detail" className="text-xs text-muted-foreground">{detail}</span>
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <BlockBubble icon={ROLE_ICON[AgentRole.Orchestrator]} label="Input" text={prompt} meta={[]} />
      <BlockBubble icon={agentIconOf(item?.agentRef ?? entry.agentRef)} label={state === RowState.Failed ? "Error" : "Output"} variant={state === RowState.Failed ? "destructive" : "muted"} text={output === "" ? nothing : output} meta={[]} />
      <span data-slot="subagent-detail" className="text-xs text-muted-foreground">
        {[detail, item?.endedAt == null ? "" : `Ended ${timeOfDay(item.endedAt)}`, took === null || Number.isNaN(took) ? "" : formatElapsed(took)].filter((part) => part !== "").join(" · ")}
      </span>
    </div>
  );
}

function ChildRow({ entry, item, open, setOpen, fixed = false }: { readonly entry: Entry; readonly item: DelegateItem | undefined; readonly open: boolean; readonly setOpen: (open: boolean) => void; readonly fixed?: boolean }): ReactNode {
  const dock = useFlag("dockEnabled");
  const { state, mark } = stateOf(entry, item);
  const title = item === undefined ? taskLine(entry.task) : item.title !== null && item.title !== "" ? taskOf(item) : taskLine(item.task);
  const toggle = (): void => setOpen(!open);
  if (fixed) {
    // the single reporter: its title line and its content, always shown, nothing to expand
    return (
      <Trace data-slot="subagent-row" data-state={state} data-session={entry.sessionId ?? undefined}>
        <div className="flex w-full min-w-0 items-center gap-1 text-sm text-muted-foreground">
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <BotIcon aria-hidden className="size-3.5 shrink-0" />
            <MarkIcon mark={mark} className={`size-3.5 shrink-0 ${state === RowState.Failed ? "text-destructive" : ""}`} />
            <TraceTitle className={state === RowState.Working ? "shimmer" : undefined}>{title === "" ? "Untitled task" : title}</TraceTitle>
          </span>
          {entry.sessionId === null ? null : (
            <button type="button" aria-label="Open sub-agent chat" title="Open sub-agent chat" onClick={() => openSession(entry.sessionId as string)} className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-muted hover:text-foreground">
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            </button>
          )}
          {dock && entry.sessionId !== null ? <OpenBeside name={title === "" ? "sub-agent" : title} sessionIds={[entry.sessionId]} /> : null}
          <span data-slot="subagent-time" className="w-16 shrink-0 text-right text-xs tabular-nums">{timeOfDay(item?.startedAt ?? null)}</span>
        </div>
        <div className="flex flex-col gap-2 pt-2">
          <ChildBody entry={entry} item={item} state={state} open />
        </div>
      </Trace>
    );
  }
  return (
    <Trace data-slot="subagent-row" data-state={state} data-session={entry.sessionId ?? undefined}>
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <div className="flex w-full min-w-0 items-center gap-1 text-sm text-muted-foreground">
          <button type="button" aria-expanded={open} onClick={toggle} className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
            <BotIcon aria-hidden className="size-3.5 shrink-0" />
            <MarkIcon mark={mark} className={`size-3.5 shrink-0 ${state === RowState.Failed ? "text-destructive" : ""}`} />
            <TraceTitle className={state === RowState.Working ? "shimmer" : undefined}>{title === "" ? "Untitled task" : title}</TraceTitle>
          </button>
          {entry.sessionId === null ? null : (
            <button type="button" aria-label="Open sub-agent chat" title="Open sub-agent chat" onClick={() => openSession(entry.sessionId as string)} className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-muted hover:text-foreground">
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            </button>
          )}
          {dock && entry.sessionId !== null ? <OpenBeside name={title === "" ? "sub-agent" : title} sessionIds={[entry.sessionId]} /> : null}
          <button type="button" aria-label={open ? "Collapse sub-agent" : "Expand sub-agent"} aria-expanded={open} onClick={toggle} className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-muted hover:text-foreground">
            <ChevronRightIcon aria-hidden className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`} />
          </button>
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
  const row = ({ entry, item }: (typeof states)[number]): ReactNode => (
    <ChildRow key={entry.key} entry={entry} item={item} open={opened[entry.key] === true} setOpen={(open) => setOpened((now) => ({ ...now, [entry.key]: open }))} />
  );
  const ids = entries.flatMap((entry) => (entry.sessionId === null ? [] : [entry.sessionId]));
  if (entries.length === 0) {
    return null;
  }
  const layout = layoutOf(kind, entries.length);
  if (layout === GroupLayout.Row) {
    return <>{states.map(row)}</>;
  }
  if (layout === GroupLayout.Captioned) {
    // one sub-agent reported: no drawer. The same one-line summary as a static caption, then its row with the content shown
    const only = states[0] as (typeof states)[number];
    return (
      <Trace data-slot="subagent-group" data-kind={kind} data-layout={layout}>
        <TraceLine status={running ? "running" : undefined}>
          <BotIcon aria-hidden className="size-4 shrink-0" />
          <TraceTitle>{headerText(kind, summary)}</TraceTitle>
        </TraceLine>
        <ChildRow key={only.entry.key} entry={only.entry} item={only.item} open setOpen={() => undefined} fixed />
      </Trace>
    );
  }
  const header = (
    <TraceCollapsibleTrigger>
      <TraceLine status={running ? "running" : undefined}>
        <BotIcon aria-hidden className="size-4 shrink-0" />
        <TraceTitle>{headerText(kind, summary)}</TraceTitle>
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
          {states.map(row)}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
