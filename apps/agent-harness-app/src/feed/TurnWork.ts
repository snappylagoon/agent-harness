import { BASH_TOOL, bashTitle } from "../features/chat/Adapter";
import { agentToolLabel, delegationsOf, isAgentTool } from "../features/subagents/Rows";
import type { ToolView } from "./Reducer";
import { TurnStage } from "./TurnStage";
import type { TurnView } from "./TurnView";

// What of one turn is "work" and what stays in the open (docs/APP.md, "Working and Worked for"). One pure derivation from the `TurnView`; the chat only draws it.
//
//   part (in order)                                   placement   why
//   reasoning block                                   drawer      a step
//   assistant text that is not the last message       drawer      said between steps
//   ordinary tool call that is not waiting           drawer      a step
//   agent tool call or linked delegation              outside     its row is a result the person follows
//   tool call waiting for an approval or an answer    outside     a person must see it: never hidden in a closed drawer
//   a message said while the turn worked, a report    outside     what came in is drawn where it came
//   the last assistant text, nothing of work after it final       the answer
//
//   phase     when                                         the drawn turn
//   Queued    live and not started (`pending`)             nothing above the messages
//   Working   live (running, or waiting for a person)      ONE closed row "Working for Ns" per chunk of steps (a chevron; the steps, the open
//                                                          reasoning and the text said between them open under it), what is placed Outside in
//                                                          its place between the chunks; while `state === Running`, the active row appends
//                                                          " · <activity>" (`activityOf`), and the vanilla "<spinner> Working…" row sits underneath
//   Worked    ended and at least one step                  ONE closed row "Worked for X" per chunk of steps; Outside parts between them
//   Plain     ended and no step                            no row: the answer (and the error) as they are
//
// Chunks (`WorkDrawer.tsx`, `WorkLayout`): a part placed Outside that comes between two folded parts closes one chunk and opens the next, so the steps
// before it and after it are separate drawers where they came: a steer message, a sub-agent row, a call waiting for a person, a report. While the turn
// works the last text is folded too (the answer so far); a turn that ended keeps its final message outside.
//
// The activity line under the row (`activityOf`): what the turn is doing right now, from the tools that are `running` in the order their calls came,
// else "Thinking" (the model reasons, or is between two calls). At most `ACTIVITY_MAX` labels; more say "+N more".

export const Placement = { Drawer: "drawer", Outside: "outside", Final: "final" } as const;
export type Placement = (typeof Placement)[keyof typeof Placement];

export const WorkPhase = { Queued: "queued", Working: "working", Worked: "worked", Plain: "plain" } as const;
export type WorkPhase = (typeof WorkPhase)[keyof typeof WorkPhase];

export type TurnWork = {
  /** The placement of each part of the turn, by index. */
  readonly placements: readonly Placement[];
  /** The index of the part that is the final message, or null (the turn ended on a step, or is still going). */
  readonly final: number | null;
  /** What folds: the parts placed in the drawer, plus a reasoning block still open. */
  readonly steps: number;
  readonly phase: WorkPhase;
};

/** A tool call a person must see (it waits for an approval or an answer), or one the view does not hold (it draws nothing). */
const isWaiting = (view: TurnView, callId: string): boolean => view.tools[callId] === undefined || view.tools[callId]!.status === "awaiting_approval";

export function workOf(view: TurnView): TurnWork {
  const delegated = new Set(delegationsOf(view).map((one) => one.callId));
  const placements: Placement[] = view.parts.map((part) => {
    switch (part.kind) {
      case "tool":
        return delegated.has(part.callId) || isAgentTool(view.tools[part.callId]?.name ?? "") || isWaiting(view, part.callId) ? Placement.Outside : Placement.Drawer;
      case "user":
      case "report":
        return Placement.Outside;
      case "text":
      case "reasoning":
        return Placement.Drawer;
    }
  });
  // The final message is the last text that no step follows.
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

/** The text of the final message, or null. */
export function finalTextOf(view: TurnView, work: TurnWork): string | null {
  const part = work.final === null ? undefined : view.parts[work.final];
  return part?.kind === "text" ? part.text : null;
}

/** How long the turn worked, in ms: an ended turn from its own two times (stable across reloads), a live one up to `now`. Null when the clock is not known. */
export function elapsedOf(view: Pick<TurnView, "live" | "startedAt" | "endedAt">, now: number): number | null {
  const start = view.startedAt ?? null;
  if (start === null) return null;
  const end = view.live ? now : (view.endedAt ?? null);
  return end === null ? null : end - start;
}

// ---- the activity label: "Working for Ns - Thinking | Running rg -n foo | Reading app.ts"

/** What the activity line reads when no tool runs: the model is reasoning, between two calls, or writing its answer. */
export const ACTIVITY_THINKING = "Thinking";

/** How many running tools the activity line names; the rest are counted (`+N more`). */
export const ACTIVITY_MAX = 3;

export type TurnActivity = {
  /** At least one label: the running tools in the order of their calls, or `[ACTIVITY_THINKING]`. */
  readonly labels: readonly string[];
  /** The tools still running that are left out of `labels` (`0` when all are named, and when nothing runs). */
  readonly more: number;
};

/** The last part of a path: after the last `/` or `\`; the path itself when it has no folder. */
function baseName(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut === -1 ? path : path.slice(cut + 1);
}

/** A text field of a tool input, trimmed; "" when it is missing or not a string. */
const fieldOf = (input: Readonly<Record<string, unknown>>, key: string): string => (typeof input[key] === "string" ? (input[key] as string).trim() : "");

/** The host a URL points at, or the URL itself when it does not parse. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** What one running tool reads as in the activity line, from its name and input; an unknown tool (MCP, a script, a custom one) is "Running <name>". */
function activityLabel(tool: ToolView): string {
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
      return agentToolLabel(tool) ?? `Running ${tool.name}`;
  }
}

/**
 * What the turn is doing right now (docs/APP.md, "Working and Worked for"). A tool part is read when the view holds its call and its status is
 * `running` (`pending` and `awaiting_approval` are not running: the first has not started, the second waits for a person). The tool calls of the
 * same call id once. No running tool is `Thinking`. Pure: the chat only draws the result.
 */
export function activityOf(view: Pick<TurnView, "parts" | "tools">): TurnActivity {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const part of view.parts) {
    if (part.kind !== "tool" || seen.has(part.callId)) continue;
    seen.add(part.callId);
    const tool = view.tools[part.callId];
    if (tool !== undefined && tool.status === "running") labels.push(activityLabel(tool));
  }
  if (labels.length === 0) return { labels: [ACTIVITY_THINKING], more: 0 };
  return { labels: labels.slice(0, ACTIVITY_MAX), more: Math.max(0, labels.length - ACTIVITY_MAX) };
}

/**
 * The status of the spinner: while preparing a turn on an external harness (no part, no streaming text, no reasoning yet), say which harness we are
 * waiting for; otherwise the plain "Working…". `label` is the visible text, `aria` the spinner's accessible name.
 */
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

/** The activity line as one string: `"Running rg -n foo, Reading app.ts"`, or `"… +1 more"` past `ACTIVITY_MAX`. */
export function activityText(activity: TurnActivity): string {
  return activity.more === 0 ? activity.labels.join(", ") : `${activity.labels.join(", ")} +${activity.more} more`;
}

/** "7s", "1m 16s", "1h 2m"; a zero part is left out ("1m", "1h"); null for a missing or negative length. */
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
