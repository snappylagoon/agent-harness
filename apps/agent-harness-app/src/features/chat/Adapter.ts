import type { ToolStatus, ToolView } from "../../feed/Reducer";
import { sumDecimals } from "../../lib/Format";

// The adapter between our `TurnView` and the shadcn chat patterns (Message, Trace). The patterns take plain props, so nothing here
// depends on the Vercel `ai` package: this file only decides which line status and title a tool call or a reasoning block gets.

/** The `status` of a `TraceLine`; none is a finished call. */
export type LineStatus = "running" | "error" | "warning" | "pending" | undefined;

const LINE_STATUS: Readonly<Record<ToolStatus, LineStatus>> = {
  pending: "pending",
  awaiting_approval: "pending",
  running: "running",
  succeeded: undefined,
  failed: "error",
  denied: "error",
};

const TITLE: Readonly<Record<ToolStatus, (name: string) => string>> = {
  pending: (name) => `Queued ${name}`,
  awaiting_approval: (name) => `Waiting for approval: ${name}`,
  running: (name) => `Running ${name}`,
  succeeded: (name) => `Ran ${name}`,
  failed: (name) => `Failed to run ${name}`,
  denied: (name) => `Denied ${name}`,
};

/** The detail of a shell call the turn's cancellation killed: the row is a warning (orange), not a failure. */
export const CANCELLED_DETAIL = "cancelled";

/** Display outcome only: process failures do not change a completed tool's transport state. */
export type ToolPresentationOutcome =
  | { readonly status: Exclude<ToolStatus, "failed"> }
  | { readonly status: "failed"; readonly detail: string | null };

// Active execution wins over stale result text. Terminal errors win over a successful shell header.
// Completed shell results: nonzero/absent exit, timeout or cancellation -> failed; zero -> succeeded.
export function toolPresentationOutcome(tool: ToolView, shell = bashView(tool)): ToolPresentationOutcome {
  switch (tool.status) {
    case "pending":
    case "awaiting_approval":
    case "running":
    case "denied":
      return { status: tool.status };
    case "failed":
      return { status: "failed", detail: null };
    case "succeeded":
      if (tool.isError) return { status: "failed", detail: null };
      if (shell?.aborted) return { status: "failed", detail: CANCELLED_DETAIL };
      if (shell?.timedOut) return { status: "failed", detail: "timed out" };
      if (shell?.exit !== null && shell?.exit !== undefined && shell.exit !== 0) return { status: "failed", detail: `exit ${shell.exit}` };
      if (shell?.noExit) return { status: "failed", detail: "no exit code" };
      return { status: "succeeded" };
  }
}

export const toolLine = (tool: ToolView, outcome = toolPresentationOutcome(tool)): { readonly status: LineStatus; readonly title: string } => ({
  status: outcome.status === "failed" && outcome.detail === CANCELLED_DETAIL ? "warning" : LINE_STATUS[outcome.status],
  title: outcome.status === "failed" && outcome.detail !== null ? `Failed ${tool.name} (${outcome.detail})` : TITLE[outcome.status](tool.name),
});

/** Reasoning is a running line while the turn is live, a collapsed "Thought" after. */
export const reasoningLine = (live: boolean): { readonly status: LineStatus; readonly title: string } =>
  live ? { status: "running", title: "Thinking" } : { status: undefined, title: "Thought" };

// ---- turn state, usage and the model's window


/** The context window of a model offering, in tokens: `capabilities.input.maxTokens`; null when the offering does not say. */
export function contextWindowOf(offering: { readonly capabilities: Readonly<Record<string, unknown>> } | undefined): number | null {
  const input = offering?.capabilities["input"];
  const maxTokens = typeof input === "object" && input !== null ? (input as Record<string, unknown>)["maxTokens"] : undefined;
  return typeof maxTokens === "number" && maxTokens > 0 ? maxTokens : null;
}

export type ContextUsage = { readonly tokens: number; readonly window: number | null; readonly percent: number | null };

/** Tokens of a turn against the model's window: the percent is only there when the window is known (capped at 100). */
export function contextUsage(usage: { readonly inputTokens: number; readonly outputTokens: number }, window: number | null): ContextUsage {
  const tokens = usage.inputTokens + usage.outputTokens;
  return { tokens, window, percent: window === null ? null : Math.min(100, Math.round((tokens / window) * 100)) };
}

/** One named part of the request (the SDK's camelCase of `sessions.context.measure`'s `components`). */
export type ContextComponent = {
  readonly kind: string;
  readonly name: string | null;
  readonly tokens: number;
  readonly estimatedTokens: number;
  readonly costUsd: string | null;
};

/** The tool definitions of one MCP server (`sessions.context.measure`'s `byServer`); a null server is the tools of no server, the built-in ones. */
export type ContextServer = { readonly server: string | null; readonly tools: number; readonly tokens: number; readonly costUsd: string | null };

/** The name a server row shows. */
export const serverLabel = (server: string | null): string => server ?? "Built-in tools";

/** What `sessions.context.measure` answers. */
export type ContextMeasure = {
  readonly source: "last_request" | "transcript";
  readonly model?: string | null;
  readonly totalTokens: number;
  readonly reported: boolean;
  readonly estimatedTokens: number;
  readonly outputTokens: number | null;
  readonly inputCostUsd: string | null;
  readonly outputCostUsd: string | null;
  readonly components: readonly ContextComponent[];
  readonly notRecorded: readonly string[];
  /** The tool definitions per MCP server, largest first; the tool definitions group shows these as its parts when present. */
  readonly byServer?: readonly ContextServer[];
};

/** A group of the card: the kinds that read as one line, in the order a request is sent. */
const CONTEXT_GROUPS: readonly { readonly id: string; readonly label: string; readonly kinds: readonly string[]; readonly always?: boolean; readonly child: string }[] = [
  { id: "system", label: "System prompt", kinds: ["system"], always: true, child: "" },
  { id: "skill", label: "Skills", kinds: ["skill"], child: "skill" },
  { id: "instructions", label: "Instructions", kinds: ["instructions"], child: "instructions" },
  { id: "tool_definition", label: "Tool definitions", kinds: ["tool_definition"], always: true, child: "tool" },
  { id: "memory", label: "Memory recall", kinds: ["memory"], child: "" },
  { id: "user", label: "User messages", kinds: ["user"], always: true, child: "" },
  { id: "file", label: "Files", kinds: ["file"], child: "file" },
  { id: "assistant", label: "Assistant messages", kinds: ["assistant"], always: true, child: "" },
  { id: "tool_call", label: "Tool calls", kinds: ["tool_call"], always: true, child: "tool" },
  { id: "tool_result", label: "Tool results", kinds: ["tool_result"], always: true, child: "tool" },
];

/** What a stored transcript cannot show, as the card names it: a group whose kind is listed in `notRecorded` says so instead of 0. */
const NOT_RECORDED_GROUP: Readonly<Record<string, string>> = { system: "system", skill: "skill", tool_definition: "tool_definition" };

export type ContextTone = "ok" | "warn" | "danger";

export type ContextRow = {
  /** The group's id (`system`, `skill`, `tool_definition`, `user` ...). */
  readonly kind: string;
  readonly label: string;
  readonly tokens: number;
  /** Of the request's tokens. */
  readonly percent: number;
  /** The group's share of the input cost; null while unpriced or not recorded. */
  readonly costUsd: string | null;
  /** The measure could not see this group (a stored transcript has no system prompt or tool definitions). */
  readonly notRecorded: boolean;
  /** Each named part (a skill, a tool), largest first, when the group has names. */
  readonly parts: readonly { readonly name: string; readonly tokens: number; readonly costUsd: string | null }[];
};

export type ContextMeter = {
  readonly tokens: number;
  readonly window: number | null;
  /** Of the window; null when it is not known (capped at 100). */
  readonly percent: number | null;
  /** Amber from 70 percent of the window, red from 90. */
  readonly tone: ContextTone;
  /** One row per group of what the request holds, in the order it is sent; a group with nothing is left out unless it is a fixed one. */
  readonly rows: readonly ContextRow[];
};

/** The sum of the costs when every one is known (a decimal string), else null: a group with an unpriced part has no cost. */
const sumCost = (costs: readonly (string | null)[]): string | null => (costs.length === 0 || costs.some((cost) => cost === null) ? null : sumDecimals(costs as readonly string[]));

/** The context in use against the window, and each group of the request with its tokens, share and cost; `bySize` puts the largest first. */
export function contextMeter(measure: ContextMeasure, window: number | null, options: { readonly bySize?: boolean } = {}): ContextMeter {
  const sum = measure.components.reduce((total, part) => total + part.tokens, 0);
  const percent = window === null ? null : Math.min(100, Math.round((measure.totalTokens / window) * 100));
  const rows = CONTEXT_GROUPS.flatMap((group): ContextRow[] => {
    const members = measure.components.filter((part) => group.kinds.includes(part.kind));
    const notRecorded = group.kinds.some((kind) => measure.notRecorded.includes(NOT_RECORDED_GROUP[kind] ?? "")) && members.length === 0;
    if (members.length === 0 && !notRecorded && !(group.always === true && measure.source === "last_request")) {
      return [];
    }
    const tokens = members.reduce((total, part) => total + part.tokens, 0);
    return [
      {
        kind: group.id,
        label: group.label,
        tokens,
        percent: sum === 0 ? 0 : Math.round((tokens / sum) * 100),
        costUsd: members.length === 0 ? null : sumCost(members.map((part) => part.costUsd)),
        notRecorded,
        parts: group.id === "tool_definition" && measure.byServer !== undefined && measure.byServer.length > 0 ? measure.byServer.map((row) => ({ name: `${serverLabel(row.server)} (${row.tools})`, tokens: row.tokens, costUsd: row.costUsd })) : group.child === "" ? [] : members.filter((part) => part.name !== null).map((part) => ({ name: part.name!, tokens: part.tokens, costUsd: part.costUsd })).sort((a, b) => b.tokens - a.tokens),
      },
    ];
  });
  return {
    tokens: measure.totalTokens,
    window,
    percent,
    tone: percent === null || percent < 70 ? "ok" : percent < 90 ? "warn" : "danger",
    rows: options.bySize === true ? [...rows].sort((a, b) => b.tokens - a.tokens) : rows,
  };
}

// ---- the shell tool (`bash`)

/** The name of the built-in shell tool: the one place the app spells it. */
export const BASH_TOOL = "bash";

/** How many lines of a command's output show before the person expands it. */
export const BASH_OUTPUT_LINES = 12;

/** A `bash` call as the chat shows it: the command, where it ran, how it ended, and its output without the status line. */
export type BashView = {
  readonly command: string;
  readonly workdir: string | null;
  /** The process's exit code; null when it was killed or the call failed before it ran. */
  readonly exit: number | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly noExit: boolean;
  readonly output: string;
  /** The first lines of the output, and how many more there are. */
  readonly shown: string;
  readonly hiddenLines: number;
};

const STATUS_LINE = /^\[(exit (-?\d+|none) in [\d.]+ s|timed out after [^\]\r\n]*|aborted after [^\]\r\n]*)\](?:\r?\n|$)/;

/** The view of a `bash` call (`tool.name` is `bash`), or null for any other tool. The output is the tool's own text, shown as it is, never as markup. */
export function bashView(tool: ToolView): BashView | null {
  if (tool.name !== BASH_TOOL) {
    return null;
  }
  const command = typeof tool.input["command"] === "string" ? tool.input["command"] : "";
  const workdir = typeof tool.input["workdir"] === "string" ? tool.input["workdir"] : null;
  const text = tool.output ?? "";
  const status = STATUS_LINE.exec(text);
  const output = status === null ? text : text.slice(status[0].length);
  const lines = output.split("\n");
  const code = status?.[2];
  return {
    command,
    workdir,
    exit: code === undefined || code === "none" ? null : Number(code),
    timedOut: status?.[1]?.startsWith("timed out") ?? false,
    aborted: status?.[1]?.startsWith("aborted") ?? false,
    noExit: code === "none",
    output,
    shown: lines.slice(0, BASH_OUTPUT_LINES).join("\n"),
    hiddenLines: Math.max(0, lines.length - BASH_OUTPUT_LINES),
  };
}

/** The line a `bash` call gets in the trace: the first line of its command, cut at 80 characters. */
export function bashTitle(command: string): string {
  const first = command.split("\n")[0] ?? "";
  return first.length > 80 ? `${first.slice(0, 79)}…` : first;
}
