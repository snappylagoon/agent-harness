import { parseJobHandle } from "@agent-harness/client-sdk";
import { AGENT_SESSION, AGENT_SESSION_MAX_WAIT_SECONDS, ASK_PARENT, AgentSessionDetail, DELEGATE_TALK_TOOL_NAMES, SEND_MESSAGE } from "../../../../../packages/core/src/DelegateTalk";

import type { ToolView } from "../../feed/Reducer";
import type { TurnView } from "../../feed/TurnView";
import { Mark } from "./States";

// The pure part of the chat's sub-agent rows (docs/APP.md, "Sub-agent rows"): which tool calls of a turn are delegations, how a delegate's state reads
// as working, done or failed, and what the group's header says (counts, elapsed time, tokens). Nothing here reads the clock: `now` is passed in.

const LAUNCH_TOOLS: ReadonlySet<string> = new Set(["agent_builder", "agent_explorer", "agent_reviewer"]);
const TALK_TOOLS: ReadonlySet<string> = new Set(DELEGATE_TALK_TOOL_NAMES);

/** The shipped agent tools have a transcript row as soon as the call is visible. */
export function isAgentTool(name: string): boolean {
  return LAUNCH_TOOLS.has(name) || TALK_TOOLS.has(name);
}

/** The call action, from the schema fields available in live and stored calls. */
export function agentToolLabel({ name, input }: Pick<ToolView, "name" | "input">): string | null {
  if (LAUNCH_TOOLS.has(name)) return `Start ${agentLabel(name)}`;
  switch (name) {
    case SEND_MESSAGE:
      return "Send agent message";
    case ASK_PARENT:
      return "Ask parent agent";
    case AGENT_SESSION: {
      const { target, detail, wait } = input;
      if (target !== undefined && (typeof target !== "string" || target.trim() === "")) return "Inspect agent session";
      if (detail !== undefined && detail !== AgentSessionDetail.Status && detail !== AgentSessionDetail.Messages && detail !== AgentSessionDetail.Full) return "Inspect agent session";
      if (wait !== undefined && (typeof wait !== "number" || !Number.isFinite(wait) || wait < 0 || wait > AGENT_SESSION_MAX_WAIT_SECONDS)) return "Inspect agent session";
      if (target === undefined) return "List running agents";
      if (typeof wait === "number" && wait > 0) return "Wait for agent session";
      if (detail === AgentSessionDetail.Status) return "Check agent status";
      if (detail === AgentSessionDetail.Full) return "Read agent transcript";
      return "Read agent messages";
    }
    default:
      return null;
  }
}

/** One delegation of a turn, read from the delegating tool call itself (its input is the task, its output the job handle). */
export type Delegation = {
  readonly callId: string;
  readonly sessionId: string;
  readonly jobId: string;
  /** The delegate's tool name: the agent it runs. */
  readonly agentRef: string;
  /** The task the lead gave it (the tool's `task` argument); "" when the call carried none. */
  readonly task: string;
};

/** The delegations among the turn's tool calls, in the order they were made. A tool whose output is no job handle with a session is not one. */
export function delegationsOf(view: Pick<TurnView, "parts" | "tools">): Delegation[] {
  const found: Delegation[] = [];
  for (const part of view.parts) {
    const tool: ToolView | undefined = part.kind === "tool" ? view.tools[part.callId] : undefined;
    const handle = tool === undefined || TALK_TOOLS.has(tool.name) || tool.status === "failed" || tool.status === "denied" || tool.isError
      ? null
      : parseJobHandle(tool.output);
    if (tool !== undefined && handle !== null) {
      found.push({ callId: tool.callId, sessionId: handle.session_id, jobId: handle.job_id, agentRef: handle.tool, task: typeof tool.input["task"] === "string" ? tool.input["task"] : "" });
    }
  }
  return found;
}

/** Group adjacent linked launches. An empty entry continues the group at the previous part. */
export function delegationGroupsOf(view: Pick<TurnView, "parts" | "tools">): ReadonlyMap<number, readonly Delegation[]> {
  const links = new Map(delegationsOf(view).map((entry) => [entry.callId, entry]));
  const groups = new Map<number, Delegation[]>();
  let group: Delegation[] | undefined;
  view.parts.forEach((part, index) => {
    const link = part.kind === "tool" ? links.get(part.callId) : undefined;
    if (link === undefined) {
      group = undefined;
    } else if (group === undefined) {
      group = [link];
      groups.set(index, group);
    } else {
      group.push(link);
      groups.set(index, []);
    }
  });
  return groups;
}

/** How a sub-agent's row reads: still going, finished, or ended badly (failed, out of steps, timed out, canceled). */
export const RowState = { Working: "working", Done: "done", Failed: "failed" } as const;
export type RowState = (typeof RowState)[keyof typeof RowState];

/** From the mark of the shared agent state (`markOf`): a turning, waiting or shield mark is still going, a check or dot is done, a cross or ban failed. */
export function rowStateOf(mark: Mark): RowState {
  switch (mark) {
    case Mark.Check:
    case Mark.Dot:
      return RowState.Done;
    case Mark.Cross:
    case Mark.Ban:
      return RowState.Failed;
    default:
      return RowState.Working;
  }
}

/** When a sub-agent ran: its start, and its end once it has one. */
export type Span = { readonly startedAt: string; readonly endedAt: string | null };

/** What the header adds up: one entry per sub-agent. `span` is the delegate's own, null while its start is unknown. */
export type Member = { readonly state: RowState; readonly span: Span | null; readonly tokens: number };

export type Summary = {
  readonly total: number;
  readonly working: number;
  readonly done: number;
  readonly failed: number;
  /** Since the first start: to now while any works, to the last end once none does; null when no start is known. */
  readonly elapsedMs: number | null;
  readonly tokens: number;
};

const ms = (iso: string | null): number | null => {
  const at = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(at) ? null : at;
};

export function summarise(members: readonly Member[], now: Date): Summary {
  const count = (state: RowState): number => members.filter((one) => one.state === state).length;
  const working = count(RowState.Working);
  const starts = members.map((one) => ms(one.span?.startedAt ?? null)).filter((at): at is number => at !== null);
  const ends = members.map((one) => ms(one.span?.endedAt ?? null)).filter((at): at is number => at !== null);
  const from = starts.length === 0 ? null : Math.min(...starts);
  const to = working > 0 || ends.length === 0 ? now.getTime() : Math.max(...ends);
  return {
    total: members.length,
    working,
    done: count(RowState.Done),
    failed: count(RowState.Failed),
    elapsedMs: from === null ? null : Math.max(0, to - from),
    tokens: members.reduce((sum, one) => sum + one.tokens, 0),
  };
}

/** "45s", "9m 15s", "2h 5m". */
export function formatElapsed(elapsedMs: number): string {
  const seconds = Math.floor(elapsedMs / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** "950", "182.9k", "12k", "1.2M": one decimal, no trailing zero. */
export function tokenLabel(tokens: number): string {
  const trim = (value: number): string => String(Number(value.toFixed(1)));
  if (tokens < 1000) {
    return String(tokens);
  }
  return tokens < 999_950 ? `${trim(tokens / 1000)}k` : `${trim(tokens / 1_000_000)}M`;
}

/** "4:39 PM": the local time of day, 12-hour. */
export function timeOfDay(iso: string | null): string {
  const at = ms(iso);
  return at === null ? "" : new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
}

/** What the header leads with: the group a lead started, or the results that came back from it. */
export const GroupKind = { KickedOff: "kicked_off", Reported: "reported" } as const;
export type GroupKind = (typeof GroupKind)[keyof typeof GroupKind];

/** A folder of sub-agents is drawn only from this many: one sub-agent is its own row, with no "Started 1 subagent" wrapper above it. */
export const MIN_GROUP_SIZE = 2;

/**
 * How a group is drawn: `Drawer` (a header "N subagents reported", a row per agent under it), `Single` (ONE that reported: header and row are merged into ONE
 * collapsible drawer), `Row` (ONE the lead started: its own row) or `None`.
 */
export const GroupLayout = { Drawer: "drawer", Single: "single", Row: "row", None: "none" } as const;
export type GroupLayout = (typeof GroupLayout)[keyof typeof GroupLayout];

/** The one decision of single versus many. */
export function layoutOf(kind: GroupKind, count: number): GroupLayout {
  if (count <= 0) {
    return GroupLayout.None;
  }
  if (count >= MIN_GROUP_SIZE) {
    return GroupLayout.Drawer;
  }
  return kind === GroupKind.Reported ? GroupLayout.Single : GroupLayout.Row;
}

const plural = (count: number): string => `${count} ${count === 1 ? "subagent" : "subagents"}`;

/** Compact group label: agent count and nonzero state counts. */
export function headerText(kind: GroupKind, summary: Summary): string {
  const parts = [kind === GroupKind.KickedOff ? `Started ${plural(summary.total)}` : `${plural(summary.total)} reported`];
  for (const [count, word] of [[summary.working, "working"], [summary.done, "done"], [summary.failed, "failed"]] as const) {
    if (count > 0) {
      parts.push(`${count} ${word}`);
    }
  }
  return parts.join(" · ");
}

/** Timing and usage stay available on hover instead of crowding the group label. */
export function summaryDetails(summary: Summary): string {
  return [summary.elapsedMs === null ? null : formatElapsed(summary.elapsedMs), summary.tokens > 0 ? `${tokenLabel(summary.tokens)} tokens` : null].filter(part => part !== null).join(" · ");
}

/** The pill of a sub-agent's report: "Message from Reviewer" (the agent's name made readable, `agentLabel`), whatever its state. */
export function reportLabel(agentRef: string): string {
  return `Message from ${agentLabel(agentRef)}`;
}

/** A sub-agent's question to the chat: "Question from Explorer", its name made readable (`agentLabel`). */
export function questionLabel(agentRef: string): string {
  return `Question from ${agentLabel(agentRef)}`;
}

/** What a sub-agent's row calls it while it works: "Starting Explorer" before its first turn has anything, "Started Explorer" once it runs (or once it ended). */
export const SubAgentRowPrefix = { Starting: "Starting", Started: "Started" } as const;
export type SubAgentRowPrefix = (typeof SubAgentRowPrefix)[keyof typeof SubAgentRowPrefix];

export function agentRowLabel(prefix: SubAgentRowPrefix, agentRef: string): string {
  return `${prefix} ${agentLabel(agentRef)}`;
}

/** What a running sub-agent's body shows when it has nothing to report yet: "Starting" while it has no turn, its current tool otherwise. */
export function subAgentActivity(turns: readonly Pick<TurnView, "parts" | "tools" | "live">[]): string {
  const last = turns.at(-1);
  return last === undefined || !last.live ? "Starting" : (currentTool(turns) ?? "Thinking");
}

/**
 * The input a starting (running) tool call asked for, as one line: a shell call's command, else its `task` (a delegation), `command`, `path`, `query` or
 * `prompt` argument, else the arguments as compact JSON; "" when the call carries none. It replaces the generic tool name in a starting row.
 */
export function requestInputOf(name: string, input: Readonly<Record<string, unknown>>): string {
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  const firstLine = (value: string): string => value.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";
  // the shell tool is `bash` (`BASH_TOOL`, Adapter.ts); a host may spell it `Bash`, so the name is compared without case
  const command = name.toLowerCase() === "bash" ? firstLine(text(input["command"])) : "";
  if (command !== "") {
    return command;
  }
  for (const key of ["task", "command", "path", "query", "prompt"]) {
    const value = firstLine(text(input[key]));
    if (value !== "") {
      return value;
    }
  }
  try {
    const json = JSON.stringify(input);
    return json === undefined || json === "{}" || json === "null" ? "" : json;
  } catch {
    return "";
  }
}

/** "general-purpose" reads "General purpose". */
export function agentLabel(agentRef: string): string {
  const words = agentRef.replace(/^agent_/, "").replace(/[-_]+/g, " ").trim();
  return words === "" ? "Agent" : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** A completed delegate's heading, shared by its transcript bubble and navigation preview. */
export const agentResultLabel = (agentRef: string): string => `${agentLabel(agentRef)} result`;

/** "General purpose · Sonnet 5.5 · 47.1k tokens": the parts that are known. */
export function detailLine(parts: { readonly agent: string; readonly model: string | null; readonly tokens: number }): string {
  return [agentLabel(parts.agent), parts.model, parts.tokens > 0 ? `${tokenLabel(parts.tokens)} tokens` : null].filter((part): part is string => part !== null && part !== "").join(" · ");
}

/**
 * What a running sub-agent is doing now: the name of the latest tool call of its latest turn, "Thinking" when that turn has made none, and null when
 * it is not running or has no turn yet.
 */
export function currentTool(turns: readonly Pick<TurnView, "parts" | "tools" | "live">[]): string | null {
  const latest = turns.at(-1);
  if (latest === undefined || !latest.live) {
    return null;
  }
  const last = [...latest.parts].reverse().find((part) => part.kind === "tool");
  return last?.kind === "tool" ? (latest.tools[last.callId]?.name ?? "Thinking") : "Thinking";
}

/** What a finished sub-agent said last: the text of its latest turn's final assistant message ("" when it said none). */
export function finalMessage(turns: readonly Pick<TurnView, "parts">[]): string {
  const parts = turns.at(-1)?.parts ?? [];
  const last = [...parts].reverse().find((part) => part.kind === "text");
  return last?.kind === "text" ? last.text : "";
}
