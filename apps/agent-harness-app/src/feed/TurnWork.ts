import { BASH_TOOL, bashTitle } from "../features/chat/Adapter";
import { agentToolLabel, delegationsOf, isAgentTool } from "../features/subagents/Rows";
import { AGENT_SESSION } from "../../../../packages/core/src/DelegateTalk";
import type { ToolView } from "./Reducer";
import { TurnStage } from "./TurnStage";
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
  const delegated = new Set(delegationsOf(view).map((one) => one.callId));
  const placements: Placement[] = view.parts.map((part) => {
    switch (part.kind) {
      case "tool": {
        const tool = view.tools[part.callId];
        const separate = tool?.name !== AGENT_SESSION && isAgentTool(tool?.name ?? "", tool?.input);
        return delegated.has(part.callId) || separate || isWaiting(view, part.callId) ? Placement.Outside : Placement.Drawer;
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
    if (placements[at] === Placement.Outside) continue;
    if (view.parts[at]!.kind === "text") {
      final = at;
      placements[at] = Placement.Final;
    }
    break;
  }
  const steps = placements.filter((one) => one === Placement.Drawer).length + (view.reasoning === "" ? 0 : 1);
  return { placements, final, steps, phase: phaseOf(view, steps) };
}

function phaseOf(view: TurnView, steps: number): WorkPhase {
  if (view.live) return view.state === TurnStage.Pending ? WorkPhase.Queued : WorkPhase.Working;
  return steps > 0 ? WorkPhase.Worked : WorkPhase.Plain;
}

export function finalTextOf(view: TurnView, work: TurnWork): string | null {
  const part = work.final === null ? undefined : view.parts[work.final];
  return part?.kind === "text" ? part.text : null;
}

export function elapsedOf(view: Pick<TurnView, "live" | "startedAt" | "endedAt">, now: number): number | null {
  const start = view.startedAt ?? null;
  if (start === null) return null;
  const end = view.live ? now : (view.endedAt ?? null);
  return end === null ? null : end - start;
}


export const ACTIVITY_THINKING = "Thinking";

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
    case "grep":
    case "glob": {
      const verb = tool.name === "grep" ? "Searching" : "Finding";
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

export function activityOf(view: Pick<TurnView, "parts" | "tools">, recipientOf?: (tool: ToolView) => string | undefined): TurnActivity {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const part of view.parts) {
    if (part.kind !== "tool" || seen.has(part.callId)) continue;
    seen.add(part.callId);
    const tool = view.tools[part.callId];
    if (tool !== undefined && tool.status === "running") labels.push(activityLabel(tool, recipientOf?.(tool)));
  }
  if (labels.length === 0) return { labels: [ACTIVITY_THINKING], more: 0 };
  return { labels: labels.slice(0, ACTIVITY_MAX), more: Math.max(0, labels.length - ACTIVITY_MAX) };
}

export function turnSpinnerStatus(
  view: Pick<TurnView, "parts" | "streaming" | "reasoning">,
  harnessName: string | null,
): { readonly label: string; readonly aria: string } {
  const preparing = view.parts.length === 0 && view.streaming === "" && view.reasoning === "";
  if (preparing && harnessName !== null && harnessName !== "") {
    return { label: `Waiting for ${harnessName}\u2026`, aria: `Waiting for ${harnessName}` };
  }
  return { label: "Working\u2026", aria: "Working" };
}

export function activityText(activity: TurnActivity): string {
  return activity.more === 0 ? activity.labels.join(", ") : `${activity.labels.join(", ")} +${activity.more} more`;
}

export function formatElapsed(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return null;
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
  if (minutes > 0) return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  return `${seconds}s`;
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
