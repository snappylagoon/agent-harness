import type { ToolStatus, ToolView } from "../../feed/Reducer";
import { TURN_STATUS_COPY } from "../../feed/TurnStatus";
import { sumDecimals } from "../../lib/Format";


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

export const CANCELLED_DETAIL = "cancelled";

export const MOVED_TO_BACKGROUND_DETAIL = "moved to background";

export type ToolPresentationOutcome =
  | { readonly status: Exclude<ToolStatus, "failed" | "succeeded"> }
  | { readonly status: "failed"; readonly detail: string | null }
  | { readonly status: "succeeded"; readonly detail?: string | null };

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
      if (shell?.backgrounded) return { status: "succeeded", detail: MOVED_TO_BACKGROUND_DETAIL };
      if (shell?.aborted) return { status: "failed", detail: CANCELLED_DETAIL };
      if (shell?.timedOut) return { status: "failed", detail: "timed out" };
      if (shell?.exit !== null && shell?.exit !== undefined && shell.exit !== 0) return { status: "failed", detail: `exit ${shell.exit}` };
      if (shell?.noExit) return { status: "failed", detail: "no exit code" };
      return { status: "succeeded" };
  }
}

export const toolLine = (tool: ToolView, outcome = toolPresentationOutcome(tool)): { readonly status: LineStatus; readonly title: string } => ({
  status: outcome.status === "failed" && outcome.detail === CANCELLED_DETAIL ? "warning" : LINE_STATUS[outcome.status],
  title:
    outcome.status === "failed" && outcome.detail !== null
      ? `Failed ${tool.name} (${outcome.detail})`
      : outcome.status === "succeeded" && outcome.detail === MOVED_TO_BACKGROUND_DETAIL
        ? `Moved ${tool.name} to background`
        : TITLE[outcome.status](tool.name),
});

export const reasoningLine = (live: boolean): { readonly status: LineStatus; readonly title: string } =>
  live ? { status: "running", title: TURN_STATUS_COPY.thinking } : { status: undefined, title: "Thought" };



export function contextWindowOf(offering: { readonly capabilities: Readonly<Record<string, unknown>> } | undefined): number | null {
  const input = offering?.capabilities["input"];
  const maxTokens = typeof input === "object" && input !== null ? (input as Record<string, unknown>)["maxTokens"] : undefined;
  return typeof maxTokens === "number" && maxTokens > 0 ? maxTokens : null;
}

export type ContextUsage = { readonly tokens: number; readonly window: number | null; readonly percent: number | null };

export function contextUsage(usage: { readonly inputTokens: number; readonly outputTokens: number }, window: number | null): ContextUsage {
  const tokens = usage.inputTokens + usage.outputTokens;
  return { tokens, window, percent: window === null ? null : Math.min(100, Math.round((tokens / window) * 100)) };
}

export type ContextComponent = {
  readonly kind: string;
  readonly name: string | null;
  readonly tokens: number;
  readonly estimatedTokens: number;
  readonly costUsd: string | null;
};

export type ContextServer = { readonly server: string | null; readonly tools: number; readonly tokens: number; readonly costUsd: string | null };

export const serverLabel = (server: string | null): string => server ?? "Built-in tools";

export type ContextMeasure = {
  readonly runtime?: { status: "reported" | "pending"; reasoning: string | null; previous?: { used: number; window: number | null } };
  readonly source: "last_request" | "transcript";
  readonly model?: string | null;
  readonly totalTokens: number;
  readonly reported: boolean;
  readonly estimatedTokens: number;
  readonly outputTokens: number | null;
  readonly inputCostUsd: string | null;
  readonly outputCostUsd: string | null;
  readonly components: readonly ContextComponent[];
  readonly windowTokens?: number | null;
  /** From the server: the input size over which the next call is compacted. */
  readonly compactionTrigger?: number | null;
  readonly route?: string | null;
  readonly harnessSessionId?: string | null;
  readonly notRecorded: readonly string[];
  readonly byServer?: readonly ContextServer[];
};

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

const NOT_RECORDED_GROUP: Readonly<Record<string, string>> = { system: "system", skill: "skill", tool_definition: "tool_definition" };

export type ContextTone = "ok" | "warn" | "danger";

export type ContextRow = {
  readonly kind: string;
  readonly label: string;
  readonly tokens: number;
  readonly percent: number;
  readonly costUsd: string | null;
  readonly notRecorded: boolean;
  readonly parts: readonly { readonly name: string; readonly tokens: number; readonly costUsd: string | null }[];
};

export type ContextMeter = {
  readonly tokens: number;
  readonly window: number | null;
  readonly percent: number | null;
  /** Null when there is no trigger, or none that fits the shown window. */
  readonly trigger: { readonly tokens: number; readonly fraction: number } | null;
  readonly tone: ContextTone;
  readonly rows: readonly ContextRow[];
};

const sumCost = (costs: readonly (string | null)[]): string | null => (costs.length === 0 || costs.some((cost) => cost === null) ? null : sumDecimals(costs as readonly string[]));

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
  const at = measure.compactionTrigger ?? null;
  return {
    tokens: measure.totalTokens,
    window,
    percent,
    trigger: at === null || window === null || at > window ? null : { tokens: at, fraction: at / window },
    tone: percent === null || percent < 70 ? "ok" : percent < 90 ? "warn" : "danger",
    rows: options.bySize === true ? [...rows].sort((a, b) => b.tokens - a.tokens) : rows,
  };
}


export const BASH_TOOL = "bash";

export type BashView = {
  readonly command: string;
  readonly workdir: string | null;
  readonly exit: number | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly backgrounded: boolean;
  readonly noExit: boolean;
  readonly output: string;
};

const STATUS_LINE = /^\[(exit (-?\d+|none) in [\d.]+ s|timed out after [^\]\r\n]*|aborted after [^\]\r\n]*)\](?:\r?\n|$)/;
const MOVED_BACKGROUND_LINE = /^Moved running \S+ call into background job /;

export function bashView(tool: ToolView): BashView | null {
  if (tool.name !== BASH_TOOL) {
    return null;
  }
  const command = typeof tool.input["command"] === "string" ? tool.input["command"] : "";
  const workdir = typeof tool.input["workdir"] === "string" ? tool.input["workdir"] : null;
  const text = tool.output ?? "";
  const status = STATUS_LINE.exec(text);
  const output = status === null ? text : text.slice(status[0].length);
  const code = status?.[2];
  return {
    command,
    workdir,
    exit: code === undefined || code === "none" ? null : Number(code),
    timedOut: status?.[1]?.startsWith("timed out") ?? false,
    aborted: status?.[1]?.startsWith("aborted") ?? false,
    backgrounded: status === null && MOVED_BACKGROUND_LINE.test(text),
    noExit: code === "none",
    output,
  };
}

export function bashTitle(command: string): string {
  const first = command.split("\n")[0] ?? "";
  return first.length > 80 ? `${first.slice(0, 79)}…` : first;
}
