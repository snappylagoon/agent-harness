import { BuiltinTool } from "../../../../../packages/agent/src/tools/BuiltinNames";
import { AGENT_SESSION, ASK_PARENT, SEND_MESSAGE } from "../../../../../packages/core/src/DelegateTalk";
import { isMcpNamespace } from "../../../../../packages/core/src/McpNames";
import { ToolTopic, toolTopicOf } from "../../../../../packages/core/src/ToolGroups";
import { CANCELLED_DETAIL } from "./Adapter";
import type { ToolPresentationOutcome } from "./Adapter";

// Which icon a tool row gets (docs/APP.md, "Tool row icons"). Pure: the lucide glyphs are in `features/kinds/KindIcons.ts` (`TOOL_ICONS`).
// Order of the rules: a failure or denial, then a cancellation, then a waiting ask, then the tool's own kind, else `Other`.

/** The kinds of tool row; each has one icon. A mixed group of tools is `Mixed`. */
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
  /** The row failed or was denied. */
  Alert: "alert",
  /** The row was cancelled or timed out of its own accord (an interruption, not a fault). */
  Warning: "warning",
  /** A group of rows of more than one kind. */
  Mixed: "mixed",
} as const;
export type ToolIconKind = (typeof ToolIconKind)[keyof typeof ToolIconKind];

/** The tools whose kind is told by name (the file tools differ inside one topic). Any other tool falls to its topic. */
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
  [SEND_MESSAGE]: ToolIconKind.Agent,
  [AGENT_SESSION]: ToolIconKind.Agent,
  [ASK_PARENT]: ToolIconKind.Agent,
};

/** The kind of a tool by what it is for (`toolTopicOf`); a topic not listed is `Other`. */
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

/** The kind a tool has by its name alone: an MCP tool and an unknown name are `Other`. */
export function toolKindOf(name: string): ToolIconKind {
  const named = KIND_OF_TOOL[name];
  if (named !== undefined) return named;
  if (isMcpNamespace(name)) return ToolIconKind.Other;
  return KIND_OF_TOPIC[toolTopicOf(name)] ?? ToolIconKind.Other;
}

/** The icon kind of one tool row. `shell` is the call read as a shell command (a shell call is `Shell` whatever its name). */
export function toolIconKindOf(name: string, shell: object | null, outcome: ToolPresentationOutcome): ToolIconKind {
  if (outcome.status === "denied") return ToolIconKind.Alert;
  if (outcome.status === "failed") return outcome.detail === CANCELLED_DETAIL ? ToolIconKind.Warning : ToolIconKind.Alert;
  if (outcome.status === "awaiting_approval") return ToolIconKind.Ask;
  return shell === null ? toolKindOf(name) : ToolIconKind.Shell;
}

/** The icon kind of a group of tool rows: the kind they share, `Mixed` when they differ. An empty group is `Other`. */
export function toolGroupIconKind(kinds: readonly ToolIconKind[]): ToolIconKind {
  const first = kinds[0];
  if (first === undefined) return ToolIconKind.Other;
  return kinds.every((kind) => kind === first) ? first : ToolIconKind.Mixed;
}
