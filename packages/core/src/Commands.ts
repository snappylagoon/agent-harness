
export const TEST_CHAT_MESSAGES_COMMAND = "test-chat-messages";

export const CommandErrorCode = {
  NotFound: "command_not_found",
  Disabled: "command_disabled",
  Forbidden: "command_forbidden",
  InvalidArguments: "command_invalid_arguments",
  NeedsConfirmation: "command_needs_confirmation",
} as const;
export type CommandErrorCode = (typeof CommandErrorCode)[keyof typeof CommandErrorCode];

export const COMMAND_NAME = /^[a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)*$/;

const INVOCATION = /^\/([a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)*)(?:\s+([\s\S]*))?$/;

export function commandInvocation(text: string): { readonly name: string; readonly rest: string } | null {
  const found = INVOCATION.exec(text.trim());
  return found === null ? null : { name: found[1]!, rest: (found[2] ?? "").trim() };
}

const REGEX_SPECIALS = /[\\^$.*+?()[\]{}|]/g;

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

export function commandNameMatchesAny(patterns: readonly string[], name: string): boolean {
  return patterns.some((pattern) => commandNameMatches(pattern, name));
}

export const SKILL_MENTION_LIMITS = { skills: 5, chars: 20_000 } as const;
export const PROMPT_MENTION_LIMITS = { prompts: 5, chars: 20_000 } as const;
export const USER_PROMPT_NAME = COMMAND_NAME;

const MENTION = /\[(?:\\.|[^[\]\r\n])+\]\(skill:([A-Za-z][A-Za-z0-9_:-]*)\)|(^|\s)\$([A-Za-z][A-Za-z0-9_-]*)/g;
const PROMPT_MENTION = /\[(?:\\.|[^[\]\r\n])+\]\(prompt:([a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)*)\)|(^|\s)!([a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)*)/g;

export function skillMentions(text: string): readonly string[] {
  const found: string[] = [];
  for (const match of text.matchAll(MENTION)) {
    const raw = match[1] ?? match[3] ?? "";
    const name = raw.replace(/[-_]+$/, "");
    if (name !== "" && !found.includes(name)) {
      found.push(name);
    }
  }
  return found;
}

export type SkillMention = { readonly name: string; readonly arguments: string };

export function skillMentionsWithArguments(text: string): readonly SkillMention[] {
  const found: { name: string; start: number; end: number }[] = [];
  for (const match of text.matchAll(MENTION)) {
    const linked = match[1];
    const raw = linked ?? match[3] ?? "";
    const name = raw.replace(/[-_]+$/, "");
    if (name !== "" && !found.some((one) => one.name === name)) {
      const lead = linked !== undefined ? 0 : (match[2]?.length ?? 0);
      const start = (match.index ?? 0) + lead;
      found.push({ name, start, end: (match.index ?? 0) + match[0].length });
    }
  }
  return found.map((one, index) => ({ name: one.name, arguments: text.slice(one.end, found[index + 1]?.start ?? text.length).trim() }));
}

export function promptMentions(text: string): readonly string[] {
  const found: string[] = [];
  for (const match of text.matchAll(PROMPT_MENTION)) {
    const raw = match[1] ?? match[3] ?? "";
    const name = raw.replace(/[-_]+$/, "");
    if (name !== "" && USER_PROMPT_NAME.test(name) && !found.includes(name)) {
      found.push(name);
    }
  }
  return found;
}

export type PromptMention = { readonly name: string; readonly arguments: string };

export function promptMentionsWithArguments(text: string): readonly PromptMention[] {
  const found: { name: string; start: number; end: number }[] = [];
  for (const match of text.matchAll(PROMPT_MENTION)) {
    const linked = match[1];
    const raw = linked ?? match[3] ?? "";
    const name = raw.replace(/[-_]+$/, "");
    if (name !== "" && USER_PROMPT_NAME.test(name) && !found.some((one) => one.name === name)) {
      const lead = linked !== undefined ? 0 : (match[2]?.length ?? 0);
      const start = (match.index ?? 0) + lead;
      found.push({ name, start, end: (match.index ?? 0) + match[0].length });
    }
  }
  return found.map((one, index) => ({ name: one.name, arguments: text.slice(one.end, found[index + 1]?.start ?? text.length).trim() }));
}

export const SessionActionErrorCode = {
  Busy: "session_busy",
  UnknownOperation: "unknown_operation",
  OperationNotRunnable: "operation_not_runnable",
  NothingToRun: "nothing_to_run",
  OperationFailed: "operation_failed",
  NoWorkspace: "no_workspace",
  InvalidExportName: "invalid_export_name",
} as const;
export type SessionActionErrorCode = (typeof SessionActionErrorCode)[keyof typeof SessionActionErrorCode];
