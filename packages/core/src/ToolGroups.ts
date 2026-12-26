
export const ToolGroupKind = { Derived: "derived", Custom: "custom" } as const;
export type ToolGroupKind = (typeof ToolGroupKind)[keyof typeof ToolGroupKind];

export const ToolGroupPrefix = { Topic: "topic:", Mcp: "mcp:" } as const;
export type ToolGroupPrefix = (typeof ToolGroupPrefix)[keyof typeof ToolGroupPrefix];

export const SCRIPT_TOOL_NAMES = { read: "tool_read", write: "tool_write", run: "tool_run" } as const;
export const SCRIPT_TOOL_PREFIX = "script___";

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
  readonly tools: readonly string[];
  readonly prefixes: readonly string[];
};

export const TOOL_TOPICS: readonly ToolTopicRow[] = [
  { topic: ToolTopic.Files, name: "Files", description: "Read, search, write and move files", tools: ["file_read", "file_write", "move_file", "grep", "glob", "attachment_list", "attachment_read"], prefixes: ["file_"] },
  { topic: ToolTopic.Shell, name: "Shell", description: "Run commands, terminals and background processes, and read their logs", tools: ["bash", "log_read"], prefixes: ["terminal_", "process_"] },
  { topic: ToolTopic.Candidates, name: "Candidates", description: "Run a candidate copy of the program, look at it and call it", tools: [], prefixes: ["candidate_"] },
  { topic: ToolTopic.Browser, name: "Browser", description: "Browse pages and fetch web content", tools: ["http_get"], prefixes: ["browser_"] },
  { topic: ToolTopic.Computer, name: "Computer", description: "Look at and control one granted desktop window", tools: [], prefixes: ["computer_"] },
  { topic: ToolTopic.Skills, name: "Skills", description: "Load and write skills", tools: ["skills"], prefixes: ["skill_"] },
  { topic: ToolTopic.Agents, name: "Agents", description: "Talk to delegates and to the lead", tools: ["agent_message", "agent_session", "agent_ask_parent", "agent_stop"], prefixes: [] },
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
  { topic: ToolTopic.Utilities, name: "Utilities", description: "Small helpers such as the time", tools: ["current_time", "timer"], prefixes: [] },
  { topic: ToolTopic.Other, name: "Other", description: "Tools of plugins this table does not know", tools: [], prefixes: [] },
];

export function toolTopicOf(name: string): ToolTopic {
  const row = TOOL_TOPICS.find((one) => one.tools.includes(name)) ?? TOOL_TOPICS.find((one) => one.prefixes.some((prefix) => name.startsWith(prefix)));
  return row?.topic ?? ToolTopic.Other;
}

export const ToolGroupErrorCode = {
  NotFound: "tool_group_not_found",
  Derived: "tool_group_derived",
  NameTaken: "tool_group_name_taken",
} as const;
export type ToolGroupErrorCode = (typeof ToolGroupErrorCode)[keyof typeof ToolGroupErrorCode];

export function isDerivedToolGroupId(id: string): boolean {
  return Object.values(ToolGroupPrefix).some((prefix) => id.startsWith(prefix));
}

export function toolGroupSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}
