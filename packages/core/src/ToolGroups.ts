/**
 * Tool groups (docs/TOOL_GROUPS.md): the wire words in one place. A group is a name, a description and members (tool names or
 * fnmatch patterns over them), resolved against the live registry. Derived groups are made by the host from the registry and
 * carry a prefixed id; custom groups are a person's, with an id that is a slug of the name.
 */

/** Where a group comes from. */
export const ToolGroupKind = { Derived: "derived", Custom: "custom" } as const;
export type ToolGroupKind = (typeof ToolGroupKind)[keyof typeof ToolGroupKind];

/** The prefixes of derived ids (`topic:<topic>` for what a tool is for, `mcp:<server>` for a server's tools): a custom id never has one, so the two cannot clash. */
export const ToolGroupPrefix = { Topic: "topic:", Mcp: "mcp:" } as const;
export type ToolGroupPrefix = (typeof ToolGroupPrefix)[keyof typeof ToolGroupPrefix];

/** The three fixed script tools (docs/SCRIPT_TOOLS.md): list and read, create and change, run. */
export const SCRIPT_TOOL_NAMES = { read: "tool_read", write: "tool_write", run: "tool_run" } as const;
/** A native script tool is named `script___<name>`; the prefix has one home. */
export const SCRIPT_TOOL_PREFIX = "script___";

/** What a tool is for: the semantic derived groups, in the order they are listed. `Other` holds a tool no row of `TOOL_TOPICS` names (a plugin of the deployment's own). */
export const ToolTopic = {
  Files: "files",
  Shell: "shell",
  Candidates: "candidates",
  Browser: "browser",
  Computer: "computer",
  Skills: "skills",
  Agents: "agents",
  Sessions: "sessions",
  Memory: "memory",
  Issues: "issues",
  Models: "models",
  Prompts: "prompts",
  UiPlugins: "ui-plugins",
  Scripts: "scripts",
  McpSetup: "mcp-setup",
  Automation: "automation",
  Questions: "questions",
  Utilities: "utilities",
  Other: "other",
} as const;
export type ToolTopic = (typeof ToolTopic)[keyof typeof ToolTopic];

export type ToolTopicRow = {
  readonly topic: ToolTopic;
  readonly name: string;
  readonly description: string;
  /** Tool names, exact. */
  readonly tools: readonly string[];
  /** A tool whose name starts with one of these is in the topic too, so a tool added to a family needs no row. */
  readonly prefixes: readonly string[];
};

/** The one table of the semantic groups: every built-in tool is named here (or by a prefix); the tools of an MCP server are not (each server has its own group). */
export const TOOL_TOPICS: readonly ToolTopicRow[] = [
  { topic: ToolTopic.Files, name: "Files", description: "Read, search, write and move files", tools: ["file_read", "file_write", "move_file", "grep", "glob", "attachment_list", "attachment_read"], prefixes: ["file_"] },
  { topic: ToolTopic.Shell, name: "Shell", description: "Run commands, terminals and background processes, and read their logs", tools: ["bash", "log_read"], prefixes: ["terminal_", "process_"] },
  { topic: ToolTopic.Candidates, name: "Candidates", description: "Run a candidate copy of the program, look at it and call it", tools: [], prefixes: ["candidate_"] },
  { topic: ToolTopic.Browser, name: "Browser", description: "Browse pages and fetch web content", tools: ["http_get"], prefixes: ["browser_"] },
  { topic: ToolTopic.Computer, name: "Computer", description: "Look at and control one granted desktop window", tools: [], prefixes: ["computer_"] },
  { topic: ToolTopic.Skills, name: "Skills", description: "Load and write skills", tools: ["skills"], prefixes: ["skill_"] },
  { topic: ToolTopic.Agents, name: "Agents", description: "Talk to delegates and to the lead", tools: ["agent_message", "agent_session", "agent_ask_parent"], prefixes: [] },
  { topic: ToolTopic.Sessions, name: "Sessions", description: "Search and read earlier sessions", tools: ["session"], prefixes: [] },
  { topic: ToolTopic.Memory, name: "Memory", description: "Search and read the facts earlier sessions kept", tools: ["memory"], prefixes: [] },
  { topic: ToolTopic.Issues, name: "Issues", description: "The task board of the chat", tools: [], prefixes: ["issue_"] },
  { topic: ToolTopic.Models, name: "Models", description: "Read, edit and test the model catalogue", tools: [], prefixes: ["model_"] },
  { topic: ToolTopic.Prompts, name: "Prompts", description: "Read and edit operation prompts", tools: [], prefixes: ["prompt_"] },
  { topic: ToolTopic.UiPlugins, name: "UI plugins", description: "Author, preview and install interface plugins", tools: [], prefixes: ["ui_plugin_"] },
  { topic: ToolTopic.Scripts, name: "Script tools", description: "Write, run and use the scripts of a person or a project as tools", tools: [SCRIPT_TOOL_NAMES.read, SCRIPT_TOOL_NAMES.write, SCRIPT_TOOL_NAMES.run], prefixes: [SCRIPT_TOOL_PREFIX] },
  { topic: ToolTopic.McpSetup, name: "MCP setup", description: "Connect MCP servers", tools: ["mcp_install"], prefixes: [] },
  { topic: ToolTopic.Automation, name: "Automation", description: "Save and read automation scripts", tools: [], prefixes: ["automation_script_"] },
  { topic: ToolTopic.Questions, name: "Questions", description: "Ask the person a question", tools: ["ask_user_question"], prefixes: [] },
  { topic: ToolTopic.Utilities, name: "Utilities", description: "Small helpers such as the time", tools: ["current_time"], prefixes: [] },
  { topic: ToolTopic.Other, name: "Other", description: "Tools of plugins this table does not know", tools: [], prefixes: [] },
];

/** The semantic group of a tool: its row of `TOOL_TOPICS` by exact name, then by prefix, else `Other`. An MCP server's tool is not asked (it is in `mcp:<server>`). */
export function toolTopicOf(name: string): ToolTopic {
  const row = TOOL_TOPICS.find((one) => one.tools.includes(name)) ?? TOOL_TOPICS.find((one) => one.prefixes.some((prefix) => name.startsWith(prefix)));
  return row?.topic ?? ToolTopic.Other;
}

/** The codes the group methods refuse with (each a row of the protocol's error table). */
export const ToolGroupErrorCode = {
  NotFound: "tool_group_not_found",
  Derived: "tool_group_derived",
  NameTaken: "tool_group_name_taken",
} as const;
export type ToolGroupErrorCode = (typeof ToolGroupErrorCode)[keyof typeof ToolGroupErrorCode];

/** Whether an id is one the host derives (it starts with a derived prefix). */
export function isDerivedToolGroupId(id: string): boolean {
  return Object.values(ToolGroupPrefix).some((prefix) => id.startsWith(prefix));
}

/** The id of a custom group: its name, lower case, runs of other characters made one `-`. Empty when the name has no letter or digit. */
export function toolGroupSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}
