import { canonicalAgentId, parseJobHandle } from "@agent-harness/client-sdk";
import { AGENT_SESSION, AGENT_START, AGENT_STOP, ASK_PARENT, CATALOG_AGENT_PREFIX, AgentSessionDetail, AGENT_TALK_TOOL_NAMES, SEND_MESSAGE } from "../../../../../packages/core/src/AgentTalk";

import type { ToolView } from "../../feed/Reducer";
import type { TurnView } from "../../feed/TurnView";
import { Mark } from "./States";


const LAUNCH_TOOLS: ReadonlySet<string> = new Set(["agent_builder", "agent_explorer", "agent_reviewer"]);
const TALK_TOOLS: ReadonlySet<string> = new Set(AGENT_TALK_TOOL_NAMES);

export function isAgentLaunchTool(name: string, input?: ToolView["input"]): boolean {
  return name === AGENT_START || LAUNCH_TOOLS.has(name) || (name.startsWith(CATALOG_AGENT_PREFIX) && !TALK_TOOLS.has(name) && typeof input?.task === "string");
}

/** What one launch call asked for: the entries of agent_start, or the single input of an `agent_<id>` call. */
export function launchEntries(input: ToolView["input"]): readonly ToolView["input"][] {
  return Array.isArray(input.agents) ? (input.agents as ToolView["input"][]) : [input];
}

function startLabel(name: string, input: ToolView["input"]): string {
  const single = launchEntries(input);
  const label = single.length === 1 ? single[0]?.name : undefined;
  if (typeof label === "string" && label.trim()) return `Start ${label.trim()}`;
  if (name !== AGENT_START) return `Start ${agentLabel(name)}`;
  const only = single.length === 1 ? single[0]?.agent : undefined;
  return typeof only === "string" ? `Start ${agentLabel(only)}` : "Start agents";
}

export function isAgentTool(name: string, input?: ToolView["input"]): boolean {
  return isAgentLaunchTool(name, input) || TALK_TOOLS.has(name);
}

export function agentToolLabel({ name, input }: Pick<ToolView, "name" | "input">, recipientLabel?: string): string | null {
  if (isAgentLaunchTool(name, input)) return startLabel(name, input);
  switch (name) {
    case SEND_MESSAGE:
      return `Send message to ${recipientLabel ?? agentLabel("")}`;
    case ASK_PARENT:
      return "Ask lead agent";
    case AGENT_STOP: {
      const agent = recipientLabel ?? null;
      return agent === null ? "Stop agent" : `Stop ${agent}`;
    }
    case AGENT_SESSION: {
      const { target, targets, detail } = input;
      if (Array.isArray(targets) && targets.length > 0 && detail === AgentSessionDetail.Status) {
        const count = new Set(targets).size;
        return count === 1 ? "Check agent status" : `Check status of ${count} sessions`;
      }
      if (target !== undefined && (typeof target !== "string" || target.trim() === "")) return "Inspect agent session";
      if (detail !== undefined && detail !== AgentSessionDetail.Status && detail !== AgentSessionDetail.Messages && detail !== AgentSessionDetail.Full) return "Inspect agent session";
      if (target === undefined) return "List running agents";
      const agent = recipientLabel ?? null;
      if (detail === AgentSessionDetail.Status) return agent === null ? "Check agent status" : `Check status of ${agent}`;
      if (detail === AgentSessionDetail.Full) return agent === null ? "Read agent transcript" : `Read transcript from ${agent}`;
      return agent === null ? "Read agent messages" : `Read messages from ${agent}`;
    }
    default:
      return null;
  }
}

export type AgentAssignment = {
  readonly callId: string;
  /** The row's own key: the call id, with `#<entry>` when one call started several agents. */
  readonly key: string;
  readonly sessionId: string;
  readonly jobId: string;
  readonly agentRef: string;
  readonly name?: string;
  readonly task: string;
};

export function assignmentsOf(view: Pick<TurnView, "parts" | "tools">): AgentAssignment[] {
  const found: AgentAssignment[] = [];
  for (const part of view.parts) {
    const tool: ToolView | undefined = part.kind === "tool" ? view.tools[part.callId] : undefined;
    if (tool === undefined || TALK_TOOLS.has(tool.name) || tool.status === "failed" || tool.status === "denied" || tool.isError) continue;
    const entries = launchEntries(tool.input);
    // agent_start writes one line for each entry, in order.
    const lines = entries.length > 1 ? (tool.output ?? "").split("\n") : [tool.output];
    entries.forEach((entry, index) => {
      const launch = tool.launches?.find(one => one.index === index);
      const handle = launch === undefined ? parseJobHandle(lines[index] ?? null)
        : { session_id: launch.sessionId, job_id: launch.jobId, tool: launch.tool };
      if (handle === null) return;
      const key = entries.length > 1 ? `${tool.callId}#${index}` : tool.callId;
      found.push({ callId: tool.callId, key, sessionId: handle.session_id, jobId: handle.job_id, agentRef: handle.tool, ...(typeof entry.name === "string" && entry.name.trim() ? { name: entry.name.trim() } : {}), task: typeof entry.task === "string" ? entry.task : "" });
    });
  }
  return found;
}

export function assignmentGroupsOf(view: Pick<TurnView, "parts" | "tools">): ReadonlyMap<number, readonly AgentAssignment[]> {
  const links = Map.groupBy(assignmentsOf(view), (entry) => entry.callId);
  const groups = new Map<number, AgentAssignment[]>();
  let group: AgentAssignment[] | undefined;
  view.parts.forEach((part, index) => {
    // Reasoning between launches is part of the same delegation flow, not a transcript boundary.
    if (part.kind === "reasoning") return;
    const link = part.kind === "tool" ? links.get(part.callId) : undefined;
    if (link === undefined) {
      group = undefined;
    } else if (group === undefined) {
      group = [...link];
      groups.set(index, group);
    } else {
      group.push(...link);
      groups.set(index, []);
    }
  });
  return groups;
}

export const RowState = { Queued: "queued", Working: "working", Done: "done", Failed: "failed" } as const;
export type RowState = (typeof RowState)[keyof typeof RowState];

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

export type Span = { readonly startedAt: string; readonly endedAt: string | null };

export type Member = { readonly state: RowState; readonly span: Span | null; readonly tokens: number };

export type Summary = {
  readonly total: number;
  readonly queued?: number;
  readonly working: number;
  readonly done: number;
  readonly failed: number;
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
    ...(count(RowState.Queued) > 0 ? { queued: count(RowState.Queued) } : {}),
    working,
    done: count(RowState.Done),
    failed: count(RowState.Failed),
    elapsedMs: from === null ? null : Math.max(0, to - from),
    tokens: members.reduce((sum, one) => sum + one.tokens, 0),
  };
}

export function formatElapsed(elapsedMs: number): string {
  const seconds = Math.floor(elapsedMs / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function tokenLabel(tokens: number): string {
  const trim = (value: number): string => String(Number(value.toFixed(1)));
  if (tokens < 1000) {
    return String(tokens);
  }
  return tokens < 999_950 ? `${trim(tokens / 1000)}k` : `${trim(tokens / 1_000_000)}M`;
}

export function timeOfDay(iso: string | null): string {
  const at = ms(iso);
  return at === null ? "" : new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
}

export const GroupKind = { KickedOff: "kicked_off", Reported: "reported" } as const;
export type GroupKind = (typeof GroupKind)[keyof typeof GroupKind];

export const MIN_GROUP_SIZE = 2;

export const GroupLayout = { Drawer: "drawer", Single: "single", Row: "row", None: "none" } as const;
export type GroupLayout = (typeof GroupLayout)[keyof typeof GroupLayout];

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

export function headerText(kind: GroupKind, summary: Summary): string {
  const parts = [kind === GroupKind.KickedOff ? `Started ${plural(summary.total)}` : `${plural(summary.total)} reported`];
  for (const [count, word] of [[summary.working, "working"], [summary.queued ?? 0, "queued"], [summary.done, "done"], [summary.failed, "failed"]] as const) {
    if (count > 0) {
      parts.push(`${count} ${word}`);
    }
  }
  return parts.join(" · ");
}

export function summaryDetails(summary: Summary): string {
  return [summary.elapsedMs === null ? null : formatElapsed(summary.elapsedMs), summary.tokens > 0 ? `${tokenLabel(summary.tokens)} tokens` : null].filter(part => part !== null).join(" · ");
}

export function reportLabel(agentRef: string, name?: string): string {
  return `Message from ${name ?? agentLabel(agentRef)}`;
}

export function backgroundJobLabel(toolName: string): string {
  return `Background ${toolName} finished`;
}

export function backgroundJobGroupText(summary: Summary): string {
  const pluralJobs = `${summary.total} background ${summary.total === 1 ? "job" : "jobs"} finished`;
  const parts = [pluralJobs];
  for (const [count, word] of [[summary.working, "working"], [summary.done, "done"], [summary.failed, "failed"]] as const) {
    if (count > 0) {
      parts.push(`${count} ${word}`);
    }
  }
  return parts.join(" · ");
}

export function questionLabel(agentRef: string): string {
  return `Question from ${agentLabel(agentRef)}`;
}

export const SubAgentRowPrefix = { Queued: "Queued", Starting: "Starting", Started: "Started" } as const;
export type SubAgentRowPrefix = (typeof SubAgentRowPrefix)[keyof typeof SubAgentRowPrefix];

export function agentRowLabel(prefix: SubAgentRowPrefix, agentRef: string, name?: string): string {
  return `${prefix} ${name ?? agentLabel(agentRef)}`;
}

export function subAgentActivity(turns: readonly Pick<TurnView, "parts" | "tools" | "live">[]): string {
  const last = turns.at(-1);
  return last === undefined || !last.live ? "Starting" : (currentTool(turns) ?? "Thinking");
}

export function requestInputOf(name: string, input: Readonly<Record<string, unknown>>): string {
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  const firstLine = (value: string): string => value.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";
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

export function agentLabel(agentRef: string): string {
  const words = canonicalAgentId(agentRef.replace(/^agent_/, "")).replace(/[-_]+/g, " ").trim();
  return words === "" ? "Agent" : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

export const agentResultLabel = (agentRef: string): string => `${agentLabel(agentRef)} result`;

export function detailLine(parts: { readonly agent: string; readonly model: string | null; readonly tokens: number }): string {
  return [agentLabel(parts.agent), parts.model, parts.tokens > 0 ? `${tokenLabel(parts.tokens)} tokens` : null].filter((part): part is string => part !== null && part !== "").join(" · ");
}

export function currentTool(turns: readonly Pick<TurnView, "parts" | "tools" | "live">[]): string | null {
  const latest = turns.at(-1);
  if (latest === undefined || !latest.live) {
    return null;
  }
  const last = [...latest.parts].reverse().find((part) => part.kind === "tool");
  return last?.kind === "tool" ? (latest.tools[last.callId]?.name ?? "Thinking") : "Thinking";
}
