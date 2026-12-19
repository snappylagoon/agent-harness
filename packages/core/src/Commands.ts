/**
 * What a command is named and refused with (docs/COMMANDS.md). The registry, the resolver and the settings share these words, so they
 * are spelled once here: the plugin package, the session settings and the host import them.
 */

/** Local rendering diagnostic, available before a session exists. */
export const TEST_CHAT_MESSAGES_COMMAND = "test-chat-messages";

/** The `code` of a refusal a command run or a command expansion gives (`SessionRefused`, `SessionNotFound`, `SessionForbidden`). */
export const CommandErrorCode = {
  /** No command of that name: the error carries `suggestions`; the app then sends the text as an ordinary message. */
  NotFound: "command_not_found",
  /** The command is off for this session (`commands.enabled`, `commands.disabled`, a workspace folder that is off). */
  Disabled: "command_disabled",
  /** The caller may not do what the command does. */
  Forbidden: "command_forbidden",
  /** The arguments do not fit the command's declaration. */
  InvalidArguments: "command_invalid_arguments",
  /** The command asks for a confirmation and the request did not say `confirmed`. */
  NeedsConfirmation: "command_needs_confirmation",
  /** A message that expands commands met a command that is not a prompt (an action or a client command is run with `commands.run`). */
  NotExpandable: "command_not_expandable",
} as const;
export type CommandErrorCode = (typeof CommandErrorCode)[keyof typeof CommandErrorCode];

/** A command name: lower case words of letters, digits, `_` and `-`, joined by `:` for a namespace (`git:status`). */
export const COMMAND_NAME = /^[a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)*$/;

const INVOCATION = /^\/([a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)*)(?:\s+([\s\S]*))?$/;

/** The name at the start of a typed message (`/review src`), and the text after it; null when the text does not start a command. */
export function commandInvocation(text: string): { readonly name: string; readonly rest: string } | null {
  const found = INVOCATION.exec(text.trim());
  return found === null ? null : { name: found[1]!, rest: (found[2] ?? "").trim() };
}

const REGEX_SPECIALS = /[\\^$.*+?()[\]{}|]/g;

/** Whether `name` is matched by `pattern`: an exact name, `*` for any run of characters (`git:*`, `*`). */
export function commandNameMatches(pattern: string, name: string): boolean {
  if (!pattern.includes("*")) {
    return pattern === name;
  }
  const source = pattern
    .split("*")
    .map((part) => part.replace(REGEX_SPECIALS, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`).test(name);
}

/** Whether any of `patterns` matches `name`. */
export function commandNameMatchesAny(patterns: readonly string[], name: string): boolean {
  return patterns.some((pattern) => commandNameMatches(pattern, name));
}

/** The most skills one message expands and the most characters its appended skill blocks add in all (docs/COMMANDS.md, "Skill mentions"). */
export const SKILL_MENTION_LIMITS = { skills: 5, chars: 20_000 } as const;

const MENTION = /(^|\s)\$([A-Za-z][A-Za-z0-9_-]*)/g;

/**
 * The names a typed message mentions as skills (`$name`), distinct, in order of first appearance. A mention starts a word: `$5`,
 * `a$b` and `$$name` (the escape) are not mentions. Whether a name is a skill is the registry's to say.
 */
export function skillMentions(text: string): readonly string[] {
  const found: string[] = [];
  for (const match of text.matchAll(MENTION)) {
    const name = match[2]!.replace(/[-_]+$/, "");
    if (name !== "" && !found.includes(name)) {
      found.push(name);
    }
  }
  return found;
}

/** A skill a message mentions and the text that goes with it: what follows the mention up to the next mention (or the end), trimmed. */
export type SkillMention = { readonly name: string; readonly arguments: string };

/** `skillMentions` with each mention's arguments (the `$ARGUMENTS` of that skill). */
export function skillMentionsWithArguments(text: string): readonly SkillMention[] {
  const found: { name: string; start: number; end: number }[] = [];
  for (const match of text.matchAll(MENTION)) {
    const name = match[2]!.replace(/[-_]+$/, "");
    if (name !== "" && !found.some((one) => one.name === name)) {
      const start = (match.index ?? 0) + match[1]!.length;
      found.push({ name, start, end: start + 1 + match[2]!.length });
    }
  }
  return found.map((one, index) => ({ name: one.name, arguments: text.slice(one.end, found[index + 1]?.start ?? text.length).trim() }));
}

/** The `code` of the refusals of the session actions that run the engine on demand (run an operation, export). */
export const SessionActionErrorCode = {
  /** A turn is running or waiting: running the operation now would race it. */
  Busy: "session_busy",
  /** The operation id is not one of the operations' table. */
  UnknownOperation: "unknown_operation",
  /** The operation exists, but a person cannot start it by hand (it runs inside a turn). */
  OperationNotRunnable: "operation_not_runnable",
  /** Nothing to run it on: the session has no turn yet, or nothing the model is shown can be summarised. */
  NothingToRun: "nothing_to_run",
  /** The operation ran and made no result (no executor decided): nothing changed. */
  OperationFailed: "operation_failed",
  /** No file tool is mounted: the session has no working folder to export into. */
  NoWorkspace: "no_workspace",
  /** The export name is not a plain file name. */
  InvalidExportName: "invalid_export_name",
} as const;
export type SessionActionErrorCode = (typeof SessionActionErrorCode)[keyof typeof SessionActionErrorCode];
