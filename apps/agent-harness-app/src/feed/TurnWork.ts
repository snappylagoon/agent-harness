import { BASH_TOOL, bashTitle } from "../features/chat/Adapter";
import { agentToolLabel, assignmentsOf, isAgentTool } from "../features/subagents/Rows";
import { AGENT_SESSION } from "@agent-harness/core/ConversationContracts";
import { BuiltinTool } from "@agent-harness/protocol/BuiltinTools";
import type { ToolView } from "./Reducer";
import { TurnStage } from "./TurnStage";
import { LiveTurnPhase, TURN_STATUS_COPY, describeActiveTurnLabel, elapsedOf, formatActiveTurnLabel, formatElapsed } from "./TurnStatus";
import type { TurnView } from "./TurnView";


export const Placement = { Drawer: "drawer", Outside: "outside", Final: "final" } as const;
export type Placement = (typeof Placement)[keyof typeof Placement];

export const WorkPhase = { Queued: "queued", Working: "working", Worked: "worked", Plain: "plain" } as const;
export type WorkPhase = (typeof WorkPhase)[keyof typeof WorkPhase];

export type TurnWork = {
  readonly placements: readonly Placement[];
  readonly final: number | null;
  readonly steps: number;
  readonly phase: WorkPhase;
};

const isWaiting = (view: TurnView, callId: string): boolean => view.tools[callId] === undefined || view.tools[callId]!.status === "awaiting_approval";

export function workOf(view: TurnView): TurnWork {
  const assigned = new Set(assignmentsOf(view).map((one) => one.callId));
  const placements: Placement[] = view.parts.map((part) => {
    switch (part.kind) {
      case "tool": {
        const tool = view.tools[part.callId];
        const separate = tool?.name !== AGENT_SESSION && isAgentTool(tool?.name ?? "", tool?.input);
        return assigned.has(part.callId) || separate || isWaiting(view, part.callId) ? Placement.Outside : Placement.Drawer;
      }
      case "user":
      case "report":
      case "compaction":
      case "skill":
        return Placement.Outside;
      case "text":
      case "reasoning":
        return Placement.Drawer;
    }
  });
  let final: number | null = null;
  for (let at = view.parts.length - 1; at >= 0; at -= 1) {
    if (placements[at] === Placement.Outside) {
      if (view.parts[at]!.kind === "user") break;
      continue;
    }
    if (view.parts[at]!.kind === "text") {
      final = at;
      placements[at] = Placement.Final;
    }
    break;
  }
  const steps = placements.filter((one) => one === Placement.Drawer).length + (view.reasoning === "" ? 0 : 1);
  return { placements, final, steps, phase: phaseOf(view, steps) };
}

/** A part is folded into a work drawer: placed in the drawer, or (while the turn works) the answer still being written. */
export const foldedAt = (work: TurnWork, index: number): boolean => work.placements[index] === Placement.Drawer || (work.phase === WorkPhase.Working && work.placements[index] === Placement.Final);

/** One work drawer: the run of folded parts that starts at part `at`. Its drawer id is `<turn id>:<at>`. */
export type FoldedGroup = { readonly at: number; readonly length: number };

/** The work drawers of a turn, in order: each is a maximal run of contiguous folded parts. */
export function foldedGroups(work: TurnWork): readonly FoldedGroup[] {
  const groups: { at: number; length: number }[] = [];
  work.placements.forEach((_, index) => {
    if (!foldedAt(work, index)) return;
    const last = groups[groups.length - 1];
    if (last !== undefined && last.at + last.length === index) last.length += 1;
    else groups.push({ at: index, length: 1 });
  });
  return groups;
}

/** What an outside part is, by itself: the same in the live view, the stored view and after older parts are prepended. */
function boundaryName(view: TurnView, at: number): string {
  const part = view.parts[at]!;
  switch (part.kind) {
    case "user":
      return `user:${part.message.messageId ?? part.message.text}`;
    case "tool":
      return `call:${view.tools[part.callId]?.toolUseId ?? part.callId}`;
    case "report":
      return `report:${part.results.map((one) => one.job_id).join("+")}`;
    case "compaction": {
      const line = part.status === "done" ? part.separator : undefined;
      return `line:${line === undefined ? part.status : (line.summaryId ?? `${line.tokensBefore}-${line.tokensAfter}`)}`;
    }
    default:
      return part.kind;
  }
}

/**
 * A work section is named by what ends it (the next outside part, else the turn's end), never by where it starts:
 * older parts prepended to it, and to the turn, leave the name alone. The final answer ends nothing, so a section
 * keeps its name when the turn settles.
 */
export function sectionEndOf(view: TurnView, work: TurnWork, after: number): string {
  const ends = (at: number): boolean => !foldedAt(work, at) && work.placements[at] === Placement.Outside;
  for (let at = after; at < view.parts.length; at += 1) {
    if (!ends(at)) continue;
    const name = boundaryName(view, at);
    let same = 0;
    for (let later = at + 1; later < view.parts.length; later += 1) if (ends(later) && boundaryName(view, later) === name) same += 1;
    return same === 0 ? name : `${name}#${same}`;
  }
  return "end";
}

/** The tool use ids of the clipped tool results inside one group: what its drawer must load when it opens. */
export function clippedIdsOf(view: TurnView, group: FoldedGroup): readonly string[] {
  const ids: string[] = [];
  for (const part of view.parts.slice(group.at, group.at + group.length)) {
    const tool = part.kind === "tool" ? view.tools[part.callId] : undefined;
    if (tool?.outputBytes !== undefined) ids.push(tool.toolUseId);
  }
  return ids;
}

function phaseOf(view: TurnView, steps: number): WorkPhase {
  if (view.live) return view.state === TurnStage.Pending ? WorkPhase.Queued : WorkPhase.Working;
  return steps > 0 || view.older !== undefined ? WorkPhase.Worked : WorkPhase.Plain;
}

export function finalTextOf(view: TurnView, work: TurnWork): string | null {
  const part = work.final === null ? undefined : view.parts[work.final];
  return part?.kind === "text" ? part.text : null;
}

export { elapsedOf, formatElapsed };

export const ACTIVITY_THINKING = TURN_STATUS_COPY.thinking;

export const ACTIVITY_MAX = 3;

export type TurnActivity = {
  readonly labels: readonly string[];
  readonly more: number;
};

function baseName(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut === -1 ? path : path.slice(cut + 1);
}

const fieldOf = (input: Readonly<Record<string, unknown>>, key: string): string => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

function activityLabel(tool: ToolView, recipient?: string): string {
  const { input } = tool;
  switch (tool.name) {
    case BASH_TOOL: {
      const command = fieldOf(input, "command");
      return command === "" ? "Running bash" : `Running ${bashTitle(command)}`;
    }
    case "file_read": {
      const path = fieldOf(input, "path");
      if (path === "") return "Reading a file";
      return fieldOf(input, "op") === "list" ? `Listing ${baseName(path)}` : `Reading ${baseName(path)}`;
    }
    case "file_write": {
      const path = fieldOf(input, "path");
      const verb = fieldOf(input, "op") === "edit" ? "Editing" : "Writing";
      return path === "" ? `${verb} a file` : `${verb} ${baseName(path)}`;
    }
    case "move_file": {
      const path = fieldOf(input, "from");
      return path === "" ? "Moving a file" : `Moving ${baseName(path)}`;
    }
    case BuiltinTool.Grep:
    case BuiltinTool.Glob: {
      const verb = tool.name === BuiltinTool.Grep ? "Searching" : "Finding";
      const pattern = fieldOf(input, "pattern");
      return pattern === "" ? verb : `${verb} ${pattern}`;
    }
    case "http_get": {
      const url = fieldOf(input, "url");
      return url === "" ? "Fetching a URL" : `Fetching ${hostOf(url)}`;
    }
    case "current_time":
      return "Checking the time";
    default:
      return agentToolLabel(tool, recipient) ?? `Running ${tool.name}`;
  }
}

export function activityOf(view: Pick<TurnView, "parts" | "tools"> & { readonly loopActivity?: string | null }, recipientOf?: (tool: ToolView) => string | undefined): TurnActivity {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const part of view.parts) {
    if (part.kind !== "tool" || seen.has(part.callId)) continue;
    seen.add(part.callId);
    const tool = view.tools[part.callId];
    if (tool !== undefined && tool.status === "running") labels.push(activityLabel(tool, recipientOf?.(tool)));
  }
  if (labels.length === 0) {
    const loop = view.loopActivity !== null && view.loopActivity !== undefined && view.loopActivity !== "" ? view.loopActivity : ACTIVITY_THINKING;
    return { labels: [loop], more: 0 };
  }
  return { labels: labels.slice(0, ACTIVITY_MAX), more: Math.max(0, labels.length - ACTIVITY_MAX) };
}

export function turnSpinnerStatus(
  view: Pick<TurnView, "parts" | "streaming" | "reasoning"> & { readonly cancelling?: boolean; readonly retrying?: string | null; readonly phase?: LiveTurnPhase },
  harnessName: string | null,
): { readonly label: string; readonly aria: string } {
  const phase = view.phase;
  const preparing = view.parts.length === 0 && view.streaming === "" && view.reasoning === "";
  const waitingFor = (phase === undefined && preparing) || phase === LiveTurnPhase.StartingAgent ? harnessName : null;
  return formatActiveTurnLabel(
    describeActiveTurnLabel({ cancelling: view.cancelling, retrying: view.retrying, waitingFor }, phase),
    true,
  );
}

export function activityText(activity: TurnActivity): string {
  return activity.more === 0 ? activity.labels.join(", ") : `${activity.labels.join(", ")} +${activity.more} more`;
}

export type WorkSpan = Pick<TurnView, "live" | "startedAt" | "endedAt">;

/**
 * The time span of one work section (the steps between two outside parts, such as a compaction,
 * a steer or an agent message). A section starts at its first step and ends where the next outside
 * part began; the last section of a live turn keeps running. Without part times the section
 * borrows the span of the whole turn.
 */
export function sectionSpanOf(view: TurnView, at: number, length: number, first: boolean, last: boolean): WorkSpan {
  const times = view.partTimes;
  if (times === undefined || times.length === 0) return view;
  const startedAt = first ? view.startedAt ?? null : times[at] ?? null;
  const next = times[at + length];
  const endedAt = last ? (view.live ? null : view.endedAt ?? null) : next ?? null;
  if (startedAt === null || (!last && endedAt === null)) return view;
  return { live: last && view.live, startedAt, endedAt };
}
