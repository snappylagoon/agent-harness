import { TEST_CHAT_MESSAGES_COMMAND } from "@agent-harness/core/Commands";
import { fail } from "@agent-harness/client-sdk/testing";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import type { Script } from "@agent-harness/client-sdk/testing";

import { WireErrorCode, assertNever } from "@agent-harness/client-sdk";
import { SessionActionErrorCode } from "../../../../packages/core/src/Commands";
import { TokenCountMethod, countTexts } from "../../../../packages/core/src/TextTokens";
import { TextSourceKind } from "../../../../packages/protocol/src/TextSourceKind";
import { SkillOrigin } from "../../../../packages/core/src/SkillOrigin";
import { SkillReferenceSource, SkillReferenceStatus } from "../../../../packages/core/src/SkillReferences";
import { TOOL_TOPICS, ToolGroupErrorCode, ToolGroupKind, ToolGroupPrefix, isDerivedToolGroupId, toolGroupSlug, toolTopicOf } from "../../../../packages/core/src/ToolGroups";
import { OPERATIONS } from "../../../../packages/core/src/operations/Names";
import { BrowserProfileErrorCode, browserProfileSlug } from "../../../../packages/core/src/BrowserProfiles";
import { parseBrowserProfilePatterns } from "@agent-harness/protocol/BrowserAutomation";
import { ComputerProfileErrorCode, computerProfileSlug } from "../../../../packages/core/src/ComputerProfiles";
import { parseComputerProfilePatterns } from "@agent-harness/protocol/ComputerAutomation";
import { createCommandFiles } from "./CommandFiles";
import type { DemoContext } from "./Context";
import { ClientActionId } from "../features/chat/ActionIds";
import { matchMembers } from "../features/settings/ToolGroupEditor";
import { hashOf } from "./Versions";
import type { DemoVersions } from "./Versions";

// Commands in the demo world (docs/COMMANDS.md): the lists the composer's pickers and menus show (`commands.list`, `skills.list`, `tools.list`,
// `plugins.list`) with realistic data, and `commands.run` for a few of them. A prompt command expands its template and goes through `turns.start`
// (so a running turn queues it, as in the engine); an action does what the demo can (rename, archive, label, stop ...); a client command is handed
// back. The resolution order is the engine's: unknown, off, forbidden, arguments, confirmation, then the plan. Not the engine's: nothing is read
// from a folder, and the settings of a session type do not turn a command off (the `workspace` one is always off, as the default is).

type Kind = "prompt" | "action" | "client";
type Argument = { readonly name: string; readonly description: string; readonly required: boolean; readonly type: "string" | "number" | "boolean" | "enum" | "session" | "file"; readonly choices?: readonly string[] };

export type Command = {
  readonly name: string;
  readonly description: string;
  readonly kind: Kind;
  readonly arguments?: readonly Argument[];
  readonly argumentHint?: string;
  readonly plugin: string | null;
  readonly origin: "builtin" | "user" | "workspace" | "plugin";
  readonly requires?: "view" | "run" | "admin";
  readonly access: "read" | "write" | "admin";
  readonly confirm?: boolean;
  readonly clientAction?: string;
  readonly template?: string;
  readonly disabledReason?: "workspace_off";
  readonly standing?: "active" | "shadowed" | "colliding";
  readonly override?: boolean;
};

const text = (name: string, description: string, required = false): Argument => ({ name, description, required, type: "string" });

const COMMANDS: readonly Command[] = [
  { name: "rename", description: "Rename this conversation; with no title, name it automatically now", kind: "action", arguments: [text("title", "The new title")], plugin: "commands-sessions", origin: "builtin", requires: "admin", access: "write" },
  { name: "export", description: "Write this conversation to a file in its working folder", kind: "action", arguments: [text("options", "md or json, then an optional file name")], argumentHint: "[md|json] [name]", plugin: "commands-sessions", origin: "builtin", requires: "view", access: "read" },
  { name: "archive", description: "Archive this conversation (close it)", kind: "action", plugin: "commands-sessions", origin: "builtin", requires: "admin", access: "admin", confirm: true },
  { name: "restore", description: "Restore an archived conversation", kind: "action", plugin: "commands-sessions", origin: "builtin", requires: "admin", access: "admin" },
  { name: "delete", description: "Delete this conversation for good", kind: "action", plugin: "commands-sessions", origin: "builtin", requires: "admin", access: "admin", confirm: true },
  { name: "label", description: "Set a label of this conversation", kind: "action", arguments: [text("pair", "key=value", true)], argumentHint: "<key>=<value>", plugin: "commands-sessions", origin: "builtin", requires: "admin", access: "write" },
  { name: "new", description: "Start a new conversation", kind: "client", arguments: [text("model", "The model to start with")], plugin: "commands-sessions", origin: "builtin", access: "read", clientAction: "new_session" },
  { name: "stop", description: "Stop the running turn", kind: "action", plugin: "commands-turns", origin: "builtin", requires: "run", access: "write" },
  { name: "steer", description: "Say something to the running turn", kind: "action", arguments: [text("text", "What to tell it", true)], plugin: "commands-turns", origin: "builtin", requires: "run", access: "write" },
  { name: "compact", description: "Summarise the conversation so far, now", kind: "action", arguments: [text("instructions", "What the summary should keep or focus on")], argumentHint: "[instructions]", plugin: "commands-turns", origin: "builtin", requires: "run", access: "write" },
  { name: "queue", description: "Open the queue of waiting messages", kind: "client", plugin: "commands-turns", origin: "builtin", access: "read", clientAction: "open_queue" },
  { name: "cost", description: "Show what this conversation cost", kind: "client", plugin: "commands-turns", origin: "builtin", access: "read", clientAction: "open_cost" },
  { name: "delegate", description: "Ask the model to hand a task to a sub-agent", kind: "prompt", arguments: [text("task", "The task to delegate", true)], plugin: "commands-turns", origin: "builtin", requires: "run", access: "write", template: "Delegate the following task to the sub-agent that fits it best (use its delegate tool), then report what it found.\n\nTask: $task" },
  { name: "model", description: "Choose the model of this conversation", kind: "action", arguments: [text("name", "The model address", true)], plugin: "commands-models", origin: "builtin", requires: "admin", access: "write" },
  { name: "settings", description: "Open the settings of this conversation", kind: "client", plugin: "commands-models", origin: "builtin", access: "read", clientAction: "open_settings" },
  { name: "remember", description: "Remember something about this conversation", kind: "action", arguments: [text("text", "What to remember", true)], plugin: "commands-memory", origin: "builtin", requires: "admin", access: "write" },
  { name: "memory", description: "Open the Memory screen", kind: "client", plugin: "commands-memory", origin: "builtin", access: "read", clientAction: "open_memory" },
  { name: "pwd", description: "Show the working folder of this conversation", kind: "action", plugin: "commands-files", origin: "builtin", requires: "view", access: "read" },
  { name: "attach", description: "Attach files to the next message", kind: "client", plugin: "commands-files", origin: "builtin", access: "read", clientAction: "attach_files" },
  { name: "delegates", description: "Show the sub-agents of this conversation", kind: "client", plugin: "commands-debug", origin: "builtin", access: "read", clientAction: "open_delegates" },
  { name: "tools", description: "List the tools", kind: "client", plugin: "commands-debug", origin: "builtin", access: "read", clientAction: "open_tools" },
  { name: "plugins", description: "List the mounted plugins", kind: "client", plugin: "commands-debug", origin: "builtin", access: "read", clientAction: "open_plugins" },
  { name: "help", description: "List the commands", kind: "client", arguments: [text("name", "A command to explain")], plugin: "commands-client", origin: "builtin", access: "read", clientAction: "show_help" },
  { name: TEST_CHAT_MESSAGES_COMMAND, description: "Show Markdown and rich-block test messages in this chat", kind: "client", plugin: "commands-client", origin: "builtin", access: "read", clientAction: ClientActionId.TestChatMessages },
  { name: "theme", description: "Change the theme", kind: "client", arguments: [{ name: "mode", description: "light, dark or system", required: false, type: "enum", choices: ["light", "dark", "system"] }], plugin: "commands-client", origin: "builtin", access: "read", clientAction: "set_theme" },
  { name: "review", description: "Review the changes in the working folder", kind: "prompt", arguments: [text("focus", "What to look at (a file, or a concern such as security)")], argumentHint: "[focus]", plugin: "commands-examples", origin: "plugin", requires: "run", access: "write", template: "Review the changes in the working folder. List the files you looked at, then report bugs, risky changes and missing tests, most serious first. $focus" },
  { name: "summarize", description: "Summarize a file or a folder", kind: "prompt", arguments: [{ name: "path", description: "The file or folder to summarize", required: false, type: "file" }], argumentHint: "[path]", plugin: "commands-examples", origin: "plugin", requires: "run", access: "write", template: "Summarize $path (the working folder when no path is given) in at most ten lines." },
  { name: "git:status", description: "Say what changed in the working folder", kind: "prompt", plugin: "commands-directory", origin: "user", requires: "run", access: "write", template: "Say what changed in the working folder, file by file." },
  { name: "triage", description: "Triage the open issues of this repository", kind: "prompt", plugin: null, origin: "workspace", requires: "run", access: "write", template: "Triage the open issues.", disabledReason: "workspace_off" },
  { name: "rename", description: "Rename this conversation, with a date", kind: "prompt", plugin: "commands-directory", origin: "user", requires: "run", access: "write", template: "Suggest a title with today's date for this conversation.", standing: "colliding" },
];

/** What a command is called when the typed name is near no command: the engine's `suggestNames`, in small. */
const near = (commands: readonly Command[], name: string): string[] =>
  commands.filter((one) => one.standing !== "colliding" && (one.name.startsWith(name) || name.startsWith(one.name) || (name.length >= 3 && one.name.includes(name)) || distance(name, one.name) <= 2)).map((one) => one.name).slice(0, 5);

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next.push(Math.min((next[j - 1] ?? 0) + 1, (row[j] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

const hintOf = (command: Command): string => command.argumentHint ?? (command.arguments ?? []).map((one) => (one.required ? `<${one.name}>` : `[${one.name}]`)).join(" ");

const viewOf = (command: Command, canEdit = false): Record<string, unknown> => {
  const requires = command.requires ?? (command.access === "admin" ? "admin" : command.access === "write" ? "run" : "view");
  const standing = command.standing ?? "active";
  const off = command.disabledReason ?? (standing === "active" ? null : standing);
  const cut = command.name.lastIndexOf(":");
  return {
    id: command.origin === "builtin" ? command.name : `${command.name}@${command.origin}`,
    name: command.name,
    namespace: cut < 0 ? null : command.name.slice(0, cut),
    description: command.description,
    kind: command.kind,
    arguments: command.arguments ?? [],
    argumentHint: hintOf(command),
    plugin: command.plugin,
    origin: command.origin,
    enabled: off === null,
    disabledReason: off,
    allowed: true,
    requires,
    access: command.access,
    confirm: command.confirm === true,
    override: command.override === true,
    standing,
    clientAction: command.clientAction ?? null,
    model: null,
    allowedTools: null,
    canEdit,
  };
};

/** The text after the name, split like the engine does for the demo's commands: the last argument takes the rest. */
function valuesOf(command: Command, raw: string | Record<string, unknown>): Record<string, string> | string {
  const declared = command.arguments ?? [];
  if (typeof raw !== "string") {
    const unknown = Object.keys(raw).find((key) => !declared.some((one) => one.name === key));
    return unknown === undefined ? Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, String(value)])) : `${unknown} is not an argument of this command`;
  }
  const words = raw.trim() === "" ? [] : raw.trim().split(/\s+/);
  if (declared.length === 0 && command.kind !== "prompt" && words.length > 0) return `unexpected "${raw.trim()}"`;
  const values: Record<string, string> = {};
  declared.forEach((argument, index) => {
    const given = index === declared.length - 1 ? words.slice(index).join(" ") : words[index];
    if (given !== undefined && given !== "") {
      values[argument.name] = given;
    }
  });
  return words.length > declared.length && declared.length > 0 && declared[declared.length - 1]!.type !== "string" ? `unexpected "${words.slice(declared.length).join(" ")}"` : values;
}

/** The template with `$ARGUMENTS`, `$$` and the declared `$name`s filled in (one pass, as the engine does); another `$word` stays. */
const expand = (command: Command, values: Record<string, string>, raw: string): string =>
  (command.template ?? "").replace(/\$(\$|ARGUMENTS|[A-Za-z_][A-Za-z0-9_]*)/g, (whole, token: string) => {
    if (token === "$") {
      return "$";
    }
    if (token === "ARGUMENTS") {
      return raw;
    }
    return (command.arguments ?? []).some((argument) => argument.name === token) ? (values[token] ?? "") : whole;
  });

/** What each demo skill says when a `$name` mention appends it (the engine renders the skill with no inputs; `pdf-report` needs one, so it stays a plain word). */
const SKILL_BODIES: Readonly<Record<string, string>> = {
  "release-notes": "Group the changes by kind: Added, Changed, Fixed. One line each, in the past tense.",
  "house-style": "Use plain words and short sentences. No filler.",
};

/** The engine's skill mentions in small (docs/COMMANDS.md, "Skill mentions"): each distinct `$name` at a word start that names a skill is appended once as a block; the text stays. */
export function withSkillMentions(text: string): string {
  const names = [...text.matchAll(/(^|\s)\$([A-Za-z][A-Za-z0-9_-]*)/g)].map((found) => found[2]!.replace(/[-_]+$/, ""));
  const known = [...new Set(names)].filter((name) => SKILL_BODIES[name] !== undefined).slice(0, 5);
  return known.reduce((all, name) => `${all}\n\n[Skill: ${name}]\n${SKILL_BODIES[name]}\n[/Skill]`, text);
}

/** A prompt command a demo message was sent for: its name and the line the person typed (`/name arguments`). */
export type DemoCommandLine = { readonly name: string; readonly line: string };

/**
 * The content parts of a demo user message: the typed text, then one part per appended skill block, each with its `source` (as the host stores it). A prompt
 * command's message is the two parts the host stores: the typed line (`command_line`, shown) and the expansion (`command`, hidden).
 */
export function userContent(text: string, command?: DemoCommandLine): { kind: "text"; text: string; source?: { kind: string; name: string } }[] {
  if (command !== undefined) {
    return [
      { kind: "text", text: command.line, source: { kind: TextSourceKind.CommandLine, name: command.name } },
      { kind: "text", text, source: { kind: TextSourceKind.Command, name: command.name } },
    ];
  }
  const blocks = [...text.matchAll(/\n\n\[Skill: ([^\]]+)\]\n[\s\S]*?\n\[\/Skill\]/g)];
  const first = blocks[0]?.index;
  if (first === undefined) {
    return [{ kind: "text", text }];
  }
  return [{ kind: "text", text: text.slice(0, first) }, ...blocks.map((block) => ({ kind: "text" as const, text: block[0], source: { kind: TextSourceKind.Skill as string, name: block[1]! } }))];
}

export type CommandsHooks = {
  /** Call another method of the demo (`turns.start`, `sessions.update`): what an action does is what the method does. */
  call(method: string, params: Record<string, unknown>): unknown;
};

export const SKILLS = [
  { name: "pdf-report", description: "Turn findings into a short PDF report with a summary and a table", loading: "on_demand", plugin: "skills", inputs: [{ name: "title", description: "The title of the report" }], origin: "internal", editable: false },
  { name: "release-notes", description: "Write release notes from a list of changes, grouped by kind", loading: "on_demand", plugin: "skills", inputs: [], origin: "internal", editable: false },
  { name: "house-style", description: "The writing rules of the team: plain words, short sentences, no filler", loading: "inline", plugin: "skills", inputs: [], origin: "internal", editable: false },
  { name: "code-review", description: "Review a change for bugs, from a skill folder of Claude Code", loading: "on_demand", plugin: "skills", inputs: [], origin: SkillOrigin.Claude, editable: false },
  { name: "commit-message", description: "Write a commit message from the staged changes", loading: "on_demand", plugin: "skills", inputs: [], origin: SkillOrigin.Agents, editable: false },
  { name: "test-plan", description: "Draft a test plan for a feature, from a skill folder of Codex", loading: "on_demand", plugin: "skills", inputs: [], origin: SkillOrigin.Codex, editable: false },
];

/** What the demo skills refer to: pdf-report declares one tool that is mounted and one that is not, names a third in its body, and meets an ambiguous name, an MCP server and one that is off. */
type DemoReference = { readonly name: string; readonly status: SkillReferenceStatus; readonly source?: SkillReferenceSource; readonly candidates?: readonly string[] };
const SKILL_TOOL_REFERENCES: Readonly<Record<string, readonly DemoReference[]>> = {
  "pdf-report": [
    { name: "write_note", status: SkillReferenceStatus.Found },
    { name: "file_write", status: SkillReferenceStatus.Missing },
    { name: "bash", status: SkillReferenceStatus.Found, source: SkillReferenceSource.Detected },
    { name: "search", status: SkillReferenceStatus.Ambiguous, candidates: ["docs___search", "web___search"] },
  ],
};

const SKILL_MCP_REFERENCES: Readonly<Record<string, readonly { id: string; status: SkillReferenceStatus; source: SkillReferenceSource }[]>> = {
  "pdf-report": [
    { id: "docs", status: SkillReferenceStatus.Found, source: SkillReferenceSource.Declared },
    { id: "files", status: SkillReferenceStatus.Disabled, source: SkillReferenceSource.Detected },
  ],
};

function referencesOf(skillName: string) {
  const tools = (SKILL_TOOL_REFERENCES[skillName] ?? []).map((one) => ({ name: one.name, status: one.status, source: one.source ?? SkillReferenceSource.Declared, server: null, plugin: null, candidates: [...(one.candidates ?? [])] }));
  return { tools, mcpServers: [...(SKILL_MCP_REFERENCES[skillName] ?? [])] };
}

/** What a skill's instructions say in the demo: the scripted body, or a line. */
export const skillBodyOf = (name: string): string =>
  SKILL_BODIES[name] ?? (name === "pdf-report" ? "Write the report titled $title as a PDF: a summary of a few lines, then a table of the findings." : `The instructions of ${name}.`);

/** The estimated token cost of a demo skill, by the same counter as the host's (`countTexts`): what `skills.list` rows carry as `tokens` and `tokensMethod`. */
export function skillTokensOf(name: string, description: string, body: string = skillBodyOf(name), files = ""): { tokens: { listing: number; body: number; files: number }; tokensMethod: TokenCountMethod } {
  const [listing = 0, bodyTokens = 0, filesTokens = 0] = countTexts([`- ${name}: ${description}`, body, files]);
  return { tokens: { listing, body: bodyTokens, files: filesTokens }, tokensMethod: TokenCountMethod.Estimate };
}

/** The estimated token cost of a demo tool's definition (name, description, input schema), by the same counter as the host's. */
export const toolTokensOf = (name: string, description: string, inputSchema: unknown = { type: "object", properties: {} }): number => countTexts([JSON.stringify({ name, description, inputSchema })])[0] ?? 0;

export const countsOf = (skillName: string) => {
  const refs = referencesOf(skillName);
  const all = [...refs.tools, ...refs.mcpServers];
  return { referenceCount: all.length, brokenCount: all.filter((one) => one.status !== SkillReferenceStatus.Found).length };
};

/** The demo tools that work in the session's working folder. */
const FOLDER_TOOLS = new Set(["bash"]);

/** The derived group id of a demo tool, as the host derives it: the MCP server's when it has one, else what the tool is for. */
function groupsOf(name: string, server: string | null): string[] {
  return [server === null ? `${ToolGroupPrefix.Topic}${toolTopicOf(name)}` : `${ToolGroupPrefix.Mcp}${server}`];
}
const TOOLS: readonly { name: string; description: string; access: "read" | "write" }[] = [
  { name: "bash", description: "Run a shell command in the working folder (a read-only command runs, the rest ask first)", access: "write" },
  { name: "current_time", description: "The time now", access: "read" },
  { name: "lookup", description: "Look something up in the demo's notes", access: "read" },
  { name: "write_note", description: "Save a note (asks first)", access: "write" },
];

/** The input schemas the demo shows for some tools; any other has an empty object schema. */
const TOOL_SCHEMAS: Readonly<Record<string, Record<string, unknown>>> = {
  bash: { type: "object", properties: { command: { type: "string" }, workdir: { type: "string" }, timeout_seconds: { type: "integer", default: 120 } }, required: ["command"] },
};

const PLUGINS = [
  { id: "clock", module: "@agent-harness/plugin-clock/System", registries: [], version: null, status: "mounted", title: "Clock", description: "Tells the host the time.", category: "other" },
  { id: "storage", module: "@agent-harness/plugin-storage/Storage", registries: [], version: null, status: "mounted", title: "Storage", description: "Keeps the data of the host.", category: "data" },
  { id: "models", module: "@agent-harness/plugin-models/Catalogue", registries: ["models"], version: null, status: "mounted", title: "Model catalogue", description: "Lists the models you can use.", category: "models" },
  { id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock", registries: ["providers"], version: null, status: "mounted", title: "Amazon Bedrock", description: "Serves models from Amazon Bedrock.", category: "models" },
  { id: "ollama", module: "@agent-harness/plugin-providers/Ollama", registries: ["providers"], version: null, status: "failed", title: "Ollama", description: "Serves models that run on this computer.", category: "models" },
  { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness", registries: ["harnesses"], version: null, status: "mounted", title: "Own harness", description: "Runs sessions with the own agent loop.", category: "integration", experimental: true },
  { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", registries: ["tools"], version: null, status: "mounted", title: "Built-in tools", description: "Files, shell and search tools.", category: "computer" },
  { id: "skills", module: "@agent-harness/plugin-skills/Directory", registries: ["skills"], version: null, status: "mounted", title: "Skills", description: "Finds skills in folders.", category: "other" },
  { id: "commands-sessions", module: "@agent-harness/plugin-commands/Sessions", registries: ["commands"], version: null, status: "mounted", title: "Session commands", description: "Commands for sessions.", category: "other" },
  { id: "commands-turns", module: "@agent-harness/plugin-commands/Turns", registries: ["commands"], version: null, status: "mounted", title: "Turn commands", description: "Commands for turns.", category: "other" },
  { id: "commands-examples", module: "@agent-harness/plugin-commands/Examples", registries: ["commands"], version: null, status: "mounted", title: "Example commands", description: "Commands that show how commands work.", category: "other" },
  { id: "commands-directory", module: "@agent-harness/plugin-commands/Directory", registries: ["commands"], version: null, status: "mounted", title: "Command files", description: "Finds commands in folders.", category: "other" },
] as const;

/** The demo's one community plugin (an installed marketplace one): it asks for two capabilities, one is granted and one waits for a person. */
const COMMUNITY_ID = "acme-notes";
const COMMUNITY_CAPABILITIES = [
  { capability: "contribute_tools", state: "granted" as const, enforced: true, needsSecond: false },
  { capability: "hooks_observe", state: "requested" as const, enforced: true, needsSecond: false },
];

/** The demo's community catalogue (plugins.catalogue.list): two entries, one not installed and one installed but off. What the person installs, enables or adds by URL stays in memory. */
type CardState = "available" | "installed_disabled" | "enabled";
type CatalogueRow = { id: string; title: string; author: string; description: string; repo: string; category: string; version: string; capabilities: string[]; sha256: string };
type CatalogueEntry = CatalogueRow & { state: CardState };
const COMMUNITY_CATALOGUE: readonly CatalogueRow[] = [
  { id: "acme-weather", title: "Acme weather", author: "Acme", description: "Shows the weather in a panel.", repo: "github:acme/acme-weather", category: "other", version: "1.2.0", capabilities: ["contribute_ui", "network:api.weather.example"], sha256: "a1".repeat(32) },
  { id: "acme-timer", title: "Acme timer", author: "Acme", description: "Adds a timer tool for the agent.", repo: "github:acme/acme-timer", category: "other", version: "0.3.0", capabilities: ["contribute_tools"], sha256: "b2".repeat(32) },
];
const CARD_ACTIONS: Record<CardState, readonly string[]> = { available: ["install"], installed_disabled: ["enable", "remove"], enabled: ["disable", "remove"] };

/** The demo's rows that provide a seam: turning them off would stop the host, so they cannot be turned off. */
const PLUGIN_SEAMS: ReadonlySet<string> = new Set(["clock", "storage"]);

export function createCommands(context: DemoContext, hooks: CommandsHooks, versions: DemoVersions): { readonly script: Script; readonly setCommunityEnabled: (params: { ref: string; enabled: boolean }) => unknown } {
  // the person's own prompts (editable, in memory) come after the static commands
  const files = createCommandFiles({ fixed: () => COMMANDS, view: viewOf });
  const all = (): readonly Command[] => [...COMMANDS, ...files.own()];
  // the person's switches of the shipped plugin rows (plugins.set_enabled), in memory; a switch equal to what ships is no override
  const switched = new Map<string, boolean>();
  // the person's answers to the capability requests of the community plugin (plugins.grants.*), in memory
  const answers = new Map<string, "granted" | "denied" | "revoked">();
  // the community gate and the catalogue's installed plugins (in memory): restricted until the person turns it on
  let gate: "restricted" | "allowed" = "restricted";
  const catalogue = new Map<string, CatalogueEntry>(COMMUNITY_CATALOGUE.map((row) => [row.id, { ...row, state: row.id === "acme-timer" ? "installed_disabled" : "available" }]));
  const entryOf = (id: string): CatalogueEntry => {
    const row = catalogue.get(id);
    if (row === undefined) {
      throw fail("marketplace_not_found", `"${id}" is not in the community catalogue`);
    }
    return row;
  };
  const needGate = (): void => {
    if (gate !== "allowed") {
      throw fail(AiErrorCode.CommunityRestricted, "Community plugins are off. Turn them on first.");
    }
  };
  const communityDone = (row: CatalogueEntry, message: string, changed: boolean, needsTrust: boolean) => ({
    id: row.id,
    state: needsTrust ? ("awaiting_approval" as const) : row.state,
    actions: needsTrust ? ["approve", "decline"] : [...CARD_ACTIONS[row.state]],
    changed,
    message,
    needsTrust: needsTrust ? { version: row.version, repo: row.repo, sha256: row.sha256, capabilities: row.capabilities, hashChanged: false, capabilitiesChanged: false } : null,
  });
  /** `marketplace.set_enabled` of a `<id>@community` ref: the demo's marketplace part hands these over (Backend.ts). */
  const setCommunityEnabled = (params: { ref: string; enabled: boolean }) => {
    needGate();
    const row = entryOf(params.ref.replace(/@community$/, ""));
    row.state = params.enabled ? "enabled" : "installed_disabled";
    return { kind: "plugin", ref: params.ref, name: row.title, message: `${params.enabled ? "Enabled" : "Disabled"} ${row.title}.`, changed: true };
  };
  const community = () => {
    const enabled = switched.get(COMMUNITY_ID) ?? true;
    return {
      id: COMMUNITY_ID,
      module: "acme-notes/Plugin",
      registries: ["tools"],
      version: "1.0.0",
      status: enabled ? ("mounted" as const) : ("disabled" as const),
      origin: "builtin" as const,
      enabled,
      canDisable: true,
      trust: "marketplace" as const,
      kind: "community" as const,
      title: "Acme notes",
      description: "Keeps short notes the agent can read.",
      category: "other" as const,
      author: "Acme",
      repo: "https://github.com/acme/acme-notes",
      experimental: false,
      capabilities: COMMUNITY_CAPABILITIES.map((row) => ({ ...row, state: answers.get(row.capability) ?? row.state })),
    };
  };
  const plugin = (id: string) => {
    if (id === COMMUNITY_ID) {
      return community();
    }
    const row = PLUGINS.find((item) => item.id === id);
    if (row === undefined) {
      throw fail("invalid_input", `no plugin "${id}"`);
    }
    const shipped = (row.status as string) !== "disabled";
    const enabled = switched.get(id) ?? shipped;
    return { ...row, registries: [...row.registries], experimental: "experimental" in row, status: enabled ? (shipped ? row.status : "mounted") : "disabled", origin: enabled === shipped ? "builtin" : "system_modified", enabled, canDisable: !PLUGIN_SEAMS.has(id), trust: "bundled" as const, kind: "core" as const, author: null, repo: null, capabilities: [] };
  };
  // the person's own tool groups (tool_groups.put), host-wide, in memory; the members are resolved against the tools on every read
  const custom = new Map<string, { name: string; description: string; members: string[] }>();
  const customIdsOf = (name: string): string[] => [...custom].filter(([, group]) => group.members.some((member) => matchMembers(member, [name]).length > 0)).map(([id]) => id);
  const toolGroupViews = () => {
    const names = TOOLS.map((tool) => tool.name);
    const view = (id: string, name: string, description: string, kind: ToolGroupKind, members: readonly string[], resolved: readonly string[]) => {
      const mine = TOOLS.filter((tool) => resolved.includes(tool.name));
      return { id, name, description, kind, members, memberCount: mine.length, enabledCount: mine.length, tokens: mine.reduce((sum, tool) => sum + 20 + tool.description.length, 0), tools: mine.map((tool) => tool.name) };
    };
    const derived = TOOL_TOPICS.map((row) => ({ row, members: names.filter((name) => toolTopicOf(name) === row.topic) }))
      .filter(({ members }) => members.length > 0)
      .map(({ row, members }) => view(`${ToolGroupPrefix.Topic}${row.topic}`, row.name, row.description, ToolGroupKind.Derived, members, members));
    const own = [...custom].map(([id, group]) => view(id, group.name, group.description, ToolGroupKind.Custom, group.members, names.filter((name) => group.members.some((member) => matchMembers(member, [name]).length > 0))));
    return [...own, ...derived];
  };
  // the person's browser access profiles (browser_profiles.put), host-wide, in memory
  type DemoProfile = { name: string; description: string; mode: string; patterns: readonly string[]; createdAt: string; updatedAt: string };
  const profiles = new Map<string, DemoProfile>();
  const profileView = (id: string) => {
    const { name, description, mode, patterns, createdAt, updatedAt } = profiles.get(id)!;
    return { id, name, description, mode, patterns, revision: hashOf({ name, description, mode, patterns: [...patterns] }), createdAt, updatedAt };
  };
  const profileOf = (key: string): string => {
    if (profiles.has(key)) return key;
    const byName = [...profiles].find(([, profile]) => profile.name === key);
    if (byName === undefined) {
      throw fail(BrowserProfileErrorCode.NotFound, `no browser profile "${key}"`);
    }
    return byName[0];
  };
  // the person's computer access profiles (computer_profiles.put), host-wide, in memory
  const computerProfiles = new Map<string, DemoProfile>();
  const computerProfileView = (id: string) => {
    const { name, description, mode, patterns, createdAt, updatedAt } = computerProfiles.get(id)!;
    return { id, name, description, mode, patterns, revision: hashOf({ name, description, mode, patterns: [...patterns] }), createdAt, updatedAt };
  };
  const computerProfileOf = (key: string): string => {
    if (computerProfiles.has(key)) return key;
    const byName = [...computerProfiles].find(([, profile]) => profile.name === key);
    if (byName === undefined) {
      throw fail(ComputerProfileErrorCode.NotFound, `no computer profile "${key}"`);
    }
    return byName[0];
  };
  const script: Script = {
    ...files.script,
    "browser_profiles.list": () => ({ items: [...profiles.keys()].map(profileView).sort((a, b) => a.name.localeCompare(b.name)), nextCursor: null }),
    "browser_profiles.get": (params) => ({ profile: profileView(profileOf(String(params.profileId))) }),
    "browser_profiles.put": (params) => {
      if (!context.operator) {
        throw fail(WireErrorCode.ForbiddenScope, "This needs the config:admin scope");
      }
      const { profileId, name, description, mode, patterns } = params as { profileId?: string; name: string; description?: string; mode: string; patterns: string[] };
      const id = profileId ?? browserProfileSlug(name);
      const taken = [...profiles].some(([other, profile]) => other !== id && profile.name.toLowerCase() === name.trim().toLowerCase());
      if (id === "" || taken) {
        throw fail(BrowserProfileErrorCode.NameTaken, `a profile named "${name}" exists`);
      }
      const parsed = parseBrowserProfilePatterns(patterns);
      if (!parsed.ok) {
        throw fail(BrowserProfileErrorCode.InvalidPattern, `"${parsed.pattern}" is not a valid pattern (${parsed.problem})`);
      }
      const now = new Date().toISOString();
      profiles.set(id, { name: name.trim(), description: description ?? "", mode, patterns: parsed.patterns, createdAt: profiles.get(id)?.createdAt ?? now, updatedAt: now });
      return { profile: profileView(id) };
    },
    "browser_profiles.delete": (params) => {
      if (!context.operator) {
        throw fail(WireErrorCode.ForbiddenScope, "This needs the config:admin scope");
      }
      return { removed: profiles.delete(profileOf(String(params.profileId))) };
    },
    "computer_profiles.list": () => ({ items: [...computerProfiles.keys()].map(computerProfileView).sort((a, b) => a.name.localeCompare(b.name)), nextCursor: null }),
    "computer_profiles.get": (params) => ({ profile: computerProfileView(computerProfileOf(String(params.profileId))) }),
    "computer_profiles.put": (params) => {
      if (!context.operator) {
        throw fail(WireErrorCode.ForbiddenScope, "This needs the config:admin scope");
      }
      const { profileId, name, description, mode, patterns } = params as { profileId?: string; name: string; description?: string; mode: string; patterns: string[] };
      const id = profileId ?? computerProfileSlug(name);
      const taken = [...computerProfiles].some(([other, profile]) => other !== id && profile.name.toLowerCase() === name.trim().toLowerCase());
      if (id === "" || taken) {
        throw fail(ComputerProfileErrorCode.NameTaken, `a profile named "${name}" exists`);
      }
      const parsed = parseComputerProfilePatterns(patterns);
      if (!parsed.ok) {
        throw fail(ComputerProfileErrorCode.InvalidPattern, `"${parsed.pattern}" is not a valid pattern (${parsed.problem})`);
      }
      const now = new Date().toISOString();
      computerProfiles.set(id, { name: name.trim(), description: description ?? "", mode, patterns: parsed.patterns, createdAt: computerProfiles.get(id)?.createdAt ?? now, updatedAt: now });
      return { profile: computerProfileView(id) };
    },
    "computer_profiles.delete": (params) => {
      if (!context.operator) {
        throw fail(WireErrorCode.ForbiddenScope, "This needs the config:admin scope");
      }
      return { removed: computerProfiles.delete(computerProfileOf(String(params.profileId))) };
    },
    "tool_groups.list": () => ({ items: toolGroupViews(), nextCursor: null }),
    "tool_groups.put": (params) => {
      if (!context.operator) {
        throw fail(WireErrorCode.ForbiddenScope, "This needs the config:admin scope");
      }
      const { groupId, name, description, members } = params as { groupId?: string; name: string; description?: string; members: string[] };
      if (groupId !== undefined && isDerivedToolGroupId(groupId)) {
        throw fail(ToolGroupErrorCode.Derived, `${groupId} is derived from the registry: it cannot be replaced`);
      }
      const id = groupId ?? toolGroupSlug(name);
      const taken = [...custom].some(([other, group]) => other !== id && group.name.toLowerCase() === name.trim().toLowerCase());
      if (id === "" || taken) {
        throw fail(ToolGroupErrorCode.NameTaken, `a group named "${name}" exists`);
      }
      custom.set(id, { name: name.trim(), description: description ?? "", members });
      return { group: toolGroupViews().find((group) => group.id === id)! };
    },
    "tool_groups.delete": (params) => {
      if (!context.operator) {
        throw fail(WireErrorCode.ForbiddenScope, "This needs the config:admin scope");
      }
      const id = String(params.groupId);
      if (isDerivedToolGroupId(id)) {
        throw fail(ToolGroupErrorCode.Derived, `${id} is derived from the registry: it cannot be removed`);
      }
      if (!custom.delete(id)) {
        throw fail(ToolGroupErrorCode.NotFound, `no tool group "${id}"`);
      }
      return { removed: true };
    },
    "commands.list": (params) => {
      if (params.sessionId !== undefined) {
        context.sessionOf(params.sessionId);
      }
      return { items: all().map((command) => viewOf(command, files.own().includes(command))), nextCursor: null };
    },
    "commands.run": (params) => {
      const session = params.sessionId === undefined ? null : context.sessionOf(params.sessionId);
      const name = params.command.startsWith("/") ? params.command.slice(1) : params.command;
      const command = all().find((one) => one.name === name && (one.standing ?? "active") === "active");
      if (command === undefined) {
        const suggestions = near(all(), name);
        throw fail("command_not_found", `no command /${name}${suggestions.length === 0 ? "" : `: did you mean ${suggestions.map((one) => `/${one}`).join(", ")}?`}`, { command: name, suggestions });
      }
      if (command.disabledReason !== undefined) {
        throw fail("command_disabled", `/${command.name} is off in this session (${command.disabledReason})`, { command: command.name, reason: command.disabledReason });
      }
      const raw = params.arguments ?? "";
      const values = valuesOf(command, raw);
      const missing = typeof values === "string" ? null : (command.arguments ?? []).find((argument) => argument.required && values[argument.name] === undefined);
      if (typeof values === "string" || missing !== undefined) {
        const message = typeof values === "string" ? values : `${missing!.name} is required (usage: ${hintOf(command)})`;
        throw fail("command_invalid_arguments", `/${command.name}: ${message}`, { command: command.name, hint: hintOf(command), problems: [{ kind: typeof values === "string" ? "unexpected" : "missing", message }] });
      }
      const invalidChoice = (command.arguments ?? []).find(argument => argument.type === "enum" && values[argument.name] !== undefined && !argument.choices?.includes(values[argument.name]!));
      if (invalidChoice !== undefined) throw fail("command_invalid_arguments", `/${command.name}: ${invalidChoice.name} must be ${invalidChoice.choices?.join(", ")}`, { command: command.name, hint: hintOf(command), problems: [] });
      if (session === null && command.kind !== "client") throw fail("command_forbidden", `Open a chat before running /${command.name}.`, { command: command.name, requires_session: true });
      if (command.confirm === true && params.confirmed !== true) {
        throw fail("command_needs_confirmation", `/${command.name} asks for confirmation: run it again with confirmed set`, { command: command.name });
      }
      if (command.kind === "client") return { kind: "client", command: command.name, clientAction: command.clientAction ?? "", arguments: values };
      if (session === null) throw fail("command_forbidden", `Open a chat before running /${command.name}.`, { command: command.name, requires_session: true });
      switch (command.kind) {
        case "prompt": {
          const expanded = expand(command, values, typeof raw === "string" ? raw.trim() : Object.values(values).join(" "));
          const sent = hooks.call("turns.start", { sessionId: session.id, message: expanded, commandLine: { name: command.name, line: `/${command.name}${typeof raw === "string" ? (raw.trim() === "" ? "" : ` ${raw.trim()}`) : ` ${Object.values(values).join(" ")}`}` } satisfies DemoCommandLine }) as Record<string, unknown>;
          return { kind: "prompt", command: command.name, text: expanded, ...sent };
        }
        case "action":
          return { kind: "action", command: command.name, ...action(session.id, command.name, values) };
        default:
          return assertNever(command.kind, "command kind");
      }
    },
    "skills.list": { items: SKILLS.map((skill) => ({ ...skill, ...countsOf(skill.name), scope: null, linkedTools: [], ...skillTokensOf(skill.name, skill.description) })), nextCursor: null },
    "skills.get": (params) => {
      const skill = SKILLS.find((one) => one.name === params.name);
      if (skill === undefined) {
        throw fail("skill_not_found", `no skill named '${String(params.name)}' is mounted`);
      }
      return { skill: { ...skill, ...countsOf(skill.name), scope: null, linkedTools: [], ...skillTokensOf(skill.name, skill.description), references: referencesOf(skill.name), body: skillBodyOf(skill.name), userInvocable: true, allowedTools: skill.name === "pdf-report" ? ["write_note", "write_file"] : [] } };
    },
    "skills.put": (params) => {
      if (!context.operator) {
        throw fail(WireErrorCode.ForbiddenScope, "This needs the config:admin scope");
      }
      const { name, skillMd, files, note } = params as { name: string; skillMd: string; files: Record<string, string>; note?: string };
      if (SKILLS.some((one) => one.name === name)) {
        throw fail("invalid_input", `'${name}' is not a skill of the user's: copy it to edit`);
      }
      const content = { name, skillMd, files };
      const version = versions.record("skill", name, content, "app", note ?? null);
      const skill = { name, description: "", loading: "on_demand", plugin: null, inputs: [], origin: "user", editable: true, referenceCount: 0, brokenCount: 0, ...skillTokensOf(name, "", skillMd, Object.values(files).join("\n")), references: { tools: [], mcpServers: [] }, body: skillMd, userInvocable: true, allowedTools: [] };
      return { skill, contentHash: hashOf(content), version };
    },
    "skills.export": (params) => {
      const skill = SKILLS.find((one) => one.name === params.name);
      if (skill === undefined) {
        throw fail("skill_not_found", `no skill named '${String(params.name)}' is mounted`);
      }
      if (params.format === "inline") {
        return { fileName: `${skill.name}.skill.yaml`, format: "inline", text: `- name: ${skill.name}
  description: ${JSON.stringify(skill.description)}
  body: ${JSON.stringify(SKILL_BODIES[skill.name] ?? `The instructions of ${skill.name}.`)}
`, data: null };
      }
      // an empty zip: the demo has no folders to pack
      return { fileName: `${skill.name}.zip`, format: "zip", text: null, data: "UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==" };
    },
    "tools.get": (params) => {
      const name = String(params.name);
      const tool = TOOLS.find((one) => one.name === name);
      if (tool !== undefined) {
        return { tool: { ...tool, enabled: true, workspace: null, plugin: "builtin", groups: groupsOf(name, null), inputSchema: TOOL_SCHEMAS[name] ?? { type: "object", properties: {} }, outputSchema: null, server: null, scope: null, linkedSkill: null, tokens: toolTokensOf(name, tool.description, TOOL_SCHEMAS[name]), tokensMethod: TokenCountMethod.Estimate, usedBySkills: Object.keys(SKILL_TOOL_REFERENCES).filter((skill) => SKILL_TOOL_REFERENCES[skill]?.some((one) => one.name === name)) } };
      }
      // a tool of a demo MCP server: `<server>___<tool>`, as the servers' own list has it
      const listed = hooks.call("mcp.servers.list", {}) as { items: readonly { id: string; tools: readonly { name: string; description: string; access: string }[] }[] };
      for (const server of listed.items) {
        const found = server.tools.find((one) => one.name === name);
        if (found !== undefined) {
          return { tool: { ...found, access: found.access === "read" ? "read" : "write", enabled: true, workspace: null, plugin: "mcp", groups: groupsOf(found.name, server.id), inputSchema: { type: "object", properties: { query: { type: "string", description: "What to look for" } }, required: ["query"] }, outputSchema: found.name.endsWith("___search") ? { type: "object", properties: { hits: { type: "array", items: { type: "string" } } } } : null, server: server.id, scope: null, linkedSkill: null, tokens: toolTokensOf(found.name, found.description), tokensMethod: TokenCountMethod.Estimate, usedBySkills: [] } };
        }
      }
      throw fail("tool_not_found", `no tool named '${name}' is mounted`);
    },
    "tools.list": (params) => {
      if (params.sessionId !== undefined) {
        context.sessionOf(params.sessionId);
      }
      return {
        items: TOOLS.map((tool) => ({ ...tool, enabled: true, workspace: params.sessionId !== undefined && FOLDER_TOOLS.has(tool.name) ? `~/Documents/Agent Harness/${params.sessionId}` : null, plugin: "builtin", groups: [...groupsOf(tool.name, null), ...customIdsOf(tool.name)].sort(), server: null, scope: null, linkedSkill: null, tokens: toolTokensOf(tool.name, tool.description, TOOL_SCHEMAS[tool.name]), tokensMethod: TokenCountMethod.Estimate })),
        nextCursor: null,
      };
    },
    "plugins.list": () => ({ items: [...PLUGINS.map((row) => plugin(row.id)), community()], nextCursor: null }),
    "plugins.set_enabled": (params) => {
      if (!params.enabled && !plugin(params.id).canDisable) {
        throw fail("invalid_input", `plugin "${params.id}" provides a service the host needs; it cannot be turned off`);
      }
      switched.set(params.id, params.enabled);
      return plugin(params.id);
    },
    // the bundled plugins of the demo hold what they declare; only the community one takes a person's answer
    "plugins.grants.approve": (params) => (answers.set(params.capability, "granted"), plugin(params.id)),
    "plugins.grants.deny": (params) => (answers.set(params.capability, "denied"), plugin(params.id)),
    "plugins.grants.revoke": (params) => (answers.set(params.capability, "revoked"), plugin(params.id)),
    // the demo has no kill order and no safe mode: the answers say nothing changed
    "plugins.kill": (params) => ({ id: params.id, stages: [], persisted: false }),
    // the demo keeps no audit trail
    "plugins.audit.list": () => ({ items: [], next_cursor: null }),
    "plugins.safe_mode.set": (params) => ({ enabled: params.enabled, takes_effect: "restart", persisted: false }),
    "plugins.kill_all.set": (params) => ({ enabled: params.enabled }),
    "plugins.catalogue.list": (params) => ({
      gate,
      items: [...catalogue.values()]
        .filter((row) => params.query === undefined || `${row.id} ${row.title} ${row.author} ${row.description}`.toLowerCase().includes(params.query.toLowerCase()))
        .map((row) => ({ id: row.id, title: row.title, author: row.author, description: row.description, repo: row.repo, category: row.category, installed: row.state !== "available", updateAvailable: false, version: row.state === "available" ? null : row.version, enabled: row.state === "enabled", state: row.state, actions: [...CARD_ACTIONS[row.state]] })),
    }),
    "plugins.community_gate.get": () => ({ gate }),
    "plugins.community_gate.set": (params) => ((gate = params.gate), { gate }),
    "marketplace.community.inspect": (params) => {
      const row = entryOf(params.id);
      return { id: row.id, title: row.title, description: row.description, version: row.version, repo: row.repo, capabilities: row.capabilities, entry: "index.js", sha256: row.sha256, files: ["plugin.json", "index.js"], state: row.state };
    },
    "marketplace.community.install": (params) => {
      needGate();
      const row = entryOf(params.id);
      if (!params.trusted) {
        return communityDone(row, "Approve what it asks for to install it.", false, true);
      }
      row.state = "installed_disabled";
      return communityDone(row, `Installed ${row.title}. It is off until you turn it on.`, true, false);
    },
    "marketplace.community.add_url": (params) => {
      needGate();
      const path = params.url.replace(/\/+$/, "").replace(/^(https:\/\/github\.com\/|github:)/, "");
      const id = (path.split("/").pop() ?? "plugin").toLowerCase();
      const row: CatalogueEntry = catalogue.get(id) ?? { id, title: id, author: "Unknown", description: "Added from a URL.", repo: `github:${path}`, category: "other", version: "0.1.0", capabilities: ["contribute_tools"], sha256: "c3".repeat(32), state: "available" };
      if (!params.trusted) {
        return communityDone(row, "Approve what it asks for to install it.", false, true);
      }
      row.state = "installed_disabled";
      catalogue.set(id, row);
      return communityDone(row, `Installed ${row.title}. It is off until you turn it on.`, true, false);
    },
    "marketplace.community.update_check": (params) => ({ ...communityDone(entryOf(params.id), "It is up to date.", false, false), latest: null }),
    "marketplace.community.update": (params) => communityDone(entryOf(params.id), "It is up to date.", false, false),
    "marketplace.community.uninstall": (params) => {
      const row = entryOf(params.id);
      row.state = "available";
      if (!COMMUNITY_CATALOGUE.some((one) => one.id === row.id)) {
        catalogue.delete(row.id);
      }
      return communityDone(row, `Removed ${row.title}.`, true, false);
    },
    "plugins.reset": (params) => {
      plugin(params.id);
      switched.delete(params.id);
      return plugin(params.id);
    },
  };

  /** What the demo's actions do: the same calls the engine's handlers make, through the demo's own methods. */
  function action(sessionId: string, name: string, values: Record<string, string>): { ok: boolean; message: string; effects: string[] } {
    const done = (message: string, ...effects: string[]) => ({ ok: true, message, effects });
    // the refusals that say what to do first are answered in words (the engine's `friendly`); any other error goes on
    const refusing = (work: () => { ok: boolean; message: string; effects: string[] }): { ok: boolean; message: string; effects: string[] } => {
      try {
        return work();
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        if (typeof code === "string" && (Object.values(SessionActionErrorCode) as string[]).includes(code)) {
          return { ok: false, message: (error as Error).message, effects: [] };
        }
        throw error;
      }
    };
    const count = (n: number): string => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);
    const labels = (): Record<string, string> => ({ ...(context.sessionOf(sessionId).labels) });
    switch (name) {
      case "rename": {
        if (values["title"] === undefined) {
          return refusing(() => {
            const made = hooks.call("sessions.operations.run", { sessionId, operation: OPERATIONS["title.generate"].id }) as { result: { text: string } };
            return done(`Renamed to "${made.result.text}".`, "session.title");
          });
        }
        hooks.call("sessions.update", { sessionId, title: values["title"] });
        return done(`Renamed to "${values["title"]}".`, "session.title");
      }
      case "compact":
        return refusing(() => {
          const made = hooks.call("sessions.operations.run", { sessionId, operation: OPERATIONS["summaries.session"].id, ...(values["instructions"] === undefined ? {} : { input: { guidance: values["instructions"] } }) }) as { result: { tokensBefore: number; tokensAfter: number } };
          const out = made.result;
          return done(`Compacted: ${count(out.tokensBefore)} -> ${count(out.tokensAfter)} tokens`, "session.summary");
        });
      case "export":
        return refusing(() => {
          const words = (values["options"] ?? "").split(/\s+/).filter((word) => word !== "");
          const first = words[0]?.toLowerCase();
          const format = first === "json" ? "json" : "markdown";
          const name = (first === "json" || first === "md" || first === "markdown" ? words.slice(1) : words).join(" ");
          const out = hooks.call("sessions.export", { sessionId, format, ...(name === "" ? {} : { name }) }) as { path: string; bytes: number };
          return done(`Exported to ${out.path} (${count(out.bytes)} bytes).`, "workspace.file");
        });
      case "archive":
        hooks.call("sessions.update", { sessionId, state: "closed" });
        return done("Archived.", "session.state");
      case "restore":
        hooks.call("sessions.update", { sessionId, state: "active" });
        return done("Restored.", "session.state");
      case "delete":
        hooks.call("sessions.delete", { sessionId });
        return done("Deleted.", "session.deleted");
      case "label": {
        const [key, ...rest] = (values["pair"] ?? "").split("=");
        if (key === undefined || key === "" || rest.length === 0) {
          return { ok: false, message: "/label takes a key and a value: /label <key>=<value>", effects: [] };
        }
        hooks.call("sessions.update", { sessionId, labels: { ...labels(), [key]: rest.join("=") } });
        return done(`Label ${key} set.`, "session.labels");
      }
      case "model":
        hooks.call("sessions.update", { sessionId, labels: { ...labels(), model: values["name"] ?? "" } });
        return done(`Model set to ${values["name"]}.`, "session.labels");
      case "stop": {
        const out = hooks.call("turns.cancel", { sessionId }) as { turn: unknown };
        return out.turn === null ? { ok: false, message: "No turn is running.", effects: [] } : done("Stopped.", "turn.canceled");
      }
      case "steer":
        return done("Queued: it reaches the turn at its next step.", "request.steer");
      case "remember":
        return done("Remembered.", "memory.added");
      case "pwd":
        return done(`~/Documents/Agent Harness/${sessionId}`);
      default:
        return { ok: false, message: `/${name} is not in the demo`, effects: [] };
    }
  }

  return { script, setCommunityEnabled };
}
