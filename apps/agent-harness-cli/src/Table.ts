import { UsageError } from "./Args";
import type { Command } from "./Command";
import { AI_COMMANDS } from "./commands/Ai";
import { ADMIN_COMMANDS } from "./commands/Admin";
import { AGENT_COMMANDS } from "./commands/Agents";
import { FOLDER_COMMANDS } from "./commands/Folders";
import { HISTORY_COMMANDS } from "./commands/History";
import { JOB_COMMANDS } from "./commands/Jobs";
import { ISSUE_COMMANDS } from "./commands/Issues";
import { SELF_EDIT_COMMANDS } from "./commands/SelfEdit";
import { PROJECT_COMMANDS } from "./commands/Projects";
import { MARKETPLACE_COMMANDS } from "./commands/Marketplace";
import { MCP_COMMANDS } from "./commands/Mcp";
import { MCP_VERSION_COMMANDS } from "./commands/Versions";
import { MODEL_COMMANDS } from "./commands/Models";
import { PLUGIN_COMMANDS } from "./commands/Plugins";
import { PLUGIN_DATA_COMMANDS } from "./commands/PluginData";
import { UI_COMMANDS } from "./commands/Ui";
import { PROMPT_COMMANDS } from "./commands/Prompts";
import { QUEUE_COMMANDS } from "./commands/Queue";
import { SEARCH_COMMANDS } from "./commands/Search";
import { SKILL_COMMANDS } from "./commands/Skills";
import { TOOL_COMMANDS } from "./commands/Tools";
import { TOOL_GROUP_COMMANDS } from "./commands/ToolGroups";
import { BROWSER_PROFILE_COMMANDS } from "./commands/BrowserProfiles";
import { TRACE_COMMANDS } from "./commands/Trace";
import { BRANCH_CHANGES_COMMANDS } from "./commands/BranchChanges";
import { TURN_CHANGES_COMMANDS } from "./commands/TurnChanges";
import { TURN_COMMANDS } from "./commands/Turns";
import { TYPE_COMMANDS } from "./commands/Types";
import { USAGE_COMMANDS } from "./commands/Usage";
import { WATCH_COMMANDS } from "./commands/Watch";
import { APPROVAL_COMMANDS } from "./commands/Approvals";
import { COMMAND_COMMANDS } from "./commands/Commands";
import { EVENTS_COMMANDS } from "./commands/Events";
import { FILE_COMMANDS } from "./commands/Files";
import { WEBHOOKS_COMMANDS } from "./commands/Webhooks";
import { INFO_COMMANDS } from "./commands/Info";
import { NOTIFICATIONS_COMMANDS } from "./commands/Notifications";
import { SPEECH_COMMANDS } from "./commands/Speech";
import { MEMORY_COMMANDS } from "./commands/Memory";
import { PROFILE_COMMANDS } from "./commands/Profiles";
import { RUN_COMMANDS } from "./commands/Run";
import { acp } from "./commands/Acp";
import { serve } from "./commands/Serve";
import { SESSION_COMMANDS } from "./commands/Sessions";
import { COMPLETION_COMMANDS } from "./Completion";

/** The command table: the one list the dispatch, `--help`, the completion scripts and the docs read. */
export const COMMANDS: readonly Command[] = [
  serve,
  acp,
  ...RUN_COMMANDS,
  ...SESSION_COMMANDS,
  ...FILE_COMMANDS,
  ...MEMORY_COMMANDS,
  ...APPROVAL_COMMANDS,
  ...COMMAND_COMMANDS,
  ...ADMIN_COMMANDS,
  ...AGENT_COMMANDS,
  ...FOLDER_COMMANDS,
  ...HISTORY_COMMANDS,
  ...JOB_COMMANDS,
  ...ISSUE_COMMANDS,
  ...SELF_EDIT_COMMANDS,
  ...PROJECT_COMMANDS,
  ...MARKETPLACE_COMMANDS,
  ...MCP_COMMANDS,
  ...MCP_VERSION_COMMANDS,
  ...MODEL_COMMANDS,
  ...PLUGIN_COMMANDS,
  ...PLUGIN_DATA_COMMANDS,
  ...PROMPT_COMMANDS,
  ...QUEUE_COMMANDS,
  ...SEARCH_COMMANDS,
  ...SKILL_COMMANDS,
  ...TOOL_COMMANDS,
  ...TOOL_GROUP_COMMANDS,
  ...BROWSER_PROFILE_COMMANDS,
  ...TRACE_COMMANDS,
  ...TURN_COMMANDS,
  ...TURN_CHANGES_COMMANDS,
  ...BRANCH_CHANGES_COMMANDS,
  ...TYPE_COMMANDS,
  ...UI_COMMANDS,
  ...USAGE_COMMANDS,
  ...WATCH_COMMANDS,
  ...EVENTS_COMMANDS,
  ...NOTIFICATIONS_COMMANDS,
  ...SPEECH_COMMANDS,
  ...WEBHOOKS_COMMANDS,
  ...INFO_COMMANDS,
  ...AI_COMMANDS,
  ...PROFILE_COMMANDS,
  ...COMPLETION_COMMANDS,
];

/** The words of the command line up to the first flag-looking word (a flag's value is skipped when the flag is known to take one). */
function leadingWords(argv: readonly string[], valueFlags: ReadonlySet<string>): string[] {
  const words: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--") {
      break;
    }
    if (arg.startsWith("-")) {
      if (valueFlags.has(arg)) {
        index += 1;
      }
      continue;
    }
    words.push(arg);
  }
  return words;
}

/** The command a command line names: the longest path in the table that its leading words start with. */
export function findCommand(argv: readonly string[], valueFlags: ReadonlySet<string> = new Set(), table: readonly Command[] = COMMANDS): Command | null {
  const words = leadingWords(argv, valueFlags);
  let best: Command | null = null;
  for (const command of table) {
    if (command.path.length <= words.length && command.path.every((word, i) => words[i] === word) && (best === null || command.path.length > best.path.length)) {
      best = command;
    }
  }
  return best;
}

/** Words that stand for another word of a command path (shown in help; they are not rows of the table). */
export const PATH_ALIASES: Readonly<Record<string, string>> = { list: "ls", delete: "rm", get: "show" };

const startsWith = (path: readonly string[], prefix: readonly string[]): boolean => prefix.every((word, i) => path[i] === word);

/** `argv` with the aliases of the command words replaced (`sessions list` is `sessions ls`); a word that is itself a command word stays. */
export function resolveAliases(argv: readonly string[], valueFlags: ReadonlySet<string> = new Set(), table: readonly Command[] = COMMANDS): string[] {
  const out = [...argv];
  const prefix: string[] = [];
  for (let index = 0; index < out.length; index += 1) {
    const arg = out[index]!;
    if (arg === "--") {
      break;
    }
    if (arg.startsWith("-")) {
      if (valueFlags.has(arg)) {
        index += 1;
      }
      continue;
    }
    const alias = PATH_ALIASES[arg];
    if (prefix.length > 0 && alias !== undefined && !table.some((c) => startsWith(c.path, [...prefix, arg])) && table.some((c) => startsWith(c.path, [...prefix, alias]))) {
      out[index] = alias;
      prefix.push(alias);
    } else if (table.some((c) => startsWith(c.path, [...prefix, arg]))) {
      prefix.push(arg);
    } else {
      break;
    }
  }
  return out;
}

/** The commands under a path prefix that is no command itself (`sessions`, `sessions settings`); null when there are none. */
export function findGroup(argv: readonly string[], valueFlags: ReadonlySet<string> = new Set(), table: readonly Command[] = COMMANDS): { readonly name: string; readonly commands: readonly Command[] } | null {
  const words = leadingWords(resolveAliases(argv, valueFlags, table), valueFlags);
  const commands = words.length === 0 ? [] : table.filter((c) => c.path.length > words.length && startsWith(c.path, words));
  return commands.length === 0 || table.some((c) => c.path.length === words.length && startsWith(c.path, words)) ? null : { name: words.join(" "), commands };
}

/** A near miss for an unknown first word, for the error message. */
export function suggest(word: string, table: readonly Command[] = COMMANDS): string | null {
  const first = [...new Set(table.map((command) => command.path[0]!))];
  return first.find((name) => name.startsWith(word) || word.startsWith(name)) ?? null;
}

export function unknownCommand(argv: readonly string[], table: readonly Command[] = COMMANDS): UsageError {
  const words = leadingWords(argv, new Set());
  const group = words[0] === undefined ? null : table.filter((command) => command.path[0] === words[0]);
  if (group !== null && group.length > 0) {
    return new UsageError(`${words.join(" ")} is not a command; try: ${group.map((c) => c.path.join(" ")).join(", ")}`);
  }
  const near = words[0] === undefined ? null : suggest(words[0], table);
  return new UsageError(`unknown command ${words[0] ?? ""}${near === null ? "" : ` (did you mean ${near}?)`}; see agha --help`);
}
