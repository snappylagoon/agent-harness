import { BuiltinTool } from "../../../../../packages/agent/src/tools/BuiltinNames";
import { isMcpNamespace } from "../../../../../packages/core/src/McpNames";
import { ToolTopic, toolTopicOf } from "../../../../../packages/core/src/ToolGroups";
import type { ToolView } from "../../feed/Reducer";
import { isAgentTool } from "../subagents/Rows";
import { CANCELLED_DETAIL } from "./Adapter";
import type { ToolPresentationOutcome } from "./Adapter";


export const ToolIconKind = {
  Shell: "shell",
  Read: "read",
  Edit: "edit",
  Search: "search",
  Web: "web",
  Agent: "agent",
  Ask: "ask",
  Todo: "todo",
  Other: "other",
  Alert: "alert",
  Warning: "warning",
  Mixed: "mixed",
} as const;
export type ToolIconKind = (typeof ToolIconKind)[keyof typeof ToolIconKind];

const KIND_OF_TOOL: Readonly<Record<string, ToolIconKind>> = {
  [BuiltinTool.Bash]: ToolIconKind.Shell,
  [BuiltinTool.FileRead]: ToolIconKind.Read,
  [BuiltinTool.LogRead]: ToolIconKind.Read,
  [BuiltinTool.TerminalRead]: ToolIconKind.Read,
  [BuiltinTool.FileWrite]: ToolIconKind.Edit,
  [BuiltinTool.MoveFile]: ToolIconKind.Edit,
  [BuiltinTool.Grep]: ToolIconKind.Search,
  [BuiltinTool.Glob]: ToolIconKind.Search,
  [BuiltinTool.HttpGet]: ToolIconKind.Web,
};

const KIND_OF_TOPIC: Readonly<Partial<Record<ToolTopic, ToolIconKind>>> = {
  [ToolTopic.Files]: ToolIconKind.Read,
  [ToolTopic.Shell]: ToolIconKind.Shell,
  [ToolTopic.Browser]: ToolIconKind.Web,
  [ToolTopic.Skills]: ToolIconKind.Read,
  [ToolTopic.Agents]: ToolIconKind.Agent,
  [ToolTopic.Sessions]: ToolIconKind.Search,
  [ToolTopic.Memory]: ToolIconKind.Search,
  [ToolTopic.Issues]: ToolIconKind.Todo,
  [ToolTopic.Questions]: ToolIconKind.Ask,
};

export function toolKindOf(name: string, input?: ToolView["input"]): ToolIconKind {
  if (isAgentTool(name, input)) return ToolIconKind.Agent;
  const named = KIND_OF_TOOL[name];
  if (named !== undefined) return named;
  if (isMcpNamespace(name)) return ToolIconKind.Other;
  return KIND_OF_TOPIC[toolTopicOf(name)] ?? ToolIconKind.Other;
}

export function toolIconKindOf(name: string, shell: object | null, outcome: ToolPresentationOutcome, input?: ToolView["input"]): ToolIconKind {
  if (outcome.status === "denied") return ToolIconKind.Alert;
  if (outcome.status === "failed") return outcome.detail === CANCELLED_DETAIL ? ToolIconKind.Warning : ToolIconKind.Alert;
  if (outcome.status === "awaiting_approval") return ToolIconKind.Ask;
  return shell === null ? toolKindOf(name, input) : ToolIconKind.Shell;
}

export function toolGroupIconKind(kinds: readonly ToolIconKind[]): ToolIconKind {
  const first = kinds[0];
  if (first === undefined) return ToolIconKind.Other;
  return kinds.every((kind) => kind === first) ? first : ToolIconKind.Mixed;
}
