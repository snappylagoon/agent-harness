import {
  AiMessageSchema,
  PROMPT_MENTION_LIMITS,
  SKILL_MENTION_LIMITS,
  TextSourceKind,
  assertNever,
  promptMentionsWithArguments,
  skillMentionsWithArguments,
} from "@agent-harness/core";
import type { AiMessage } from "@agent-harness/core";
import { HookEvent, HookExpansionKind, TurnHooks } from "@agent-harness/agent";
import type { SessionConfig } from "./records/Settings";
import {
  DEFAULT_COMMANDS_DISABLED,
  DEFAULT_COMMANDS_ENABLED,
  DEFAULT_COMMANDS_WORKSPACE,
  DEFAULT_USER_PROMPTS_DISABLED,
  DEFAULT_USER_PROMPTS_ENABLED,
  DEFAULT_USER_PROMPTS_WORKSPACE,
} from "./records/Settings";
import type { Session } from "./records/Session";
import { loadRunSettings } from "./services/TurnStart";
import type { SessionEnv } from "./services/Support";

export type PromptRendered = {
  readonly body: string;
  readonly argumentKeys: readonly string[];
};

export interface ICommandGate {
  promptBody?(input: {
    readonly env: SessionEnv;
    readonly session: Session;
    readonly name: string;
    readonly arguments: string;
  }): Promise<PromptRendered | null> | PromptRendered | null;
  skillBody(name: string, mention?: { readonly arguments: string; readonly sessionId: string }): string | null;
}

export type CommandSettings = {
  readonly enabled: readonly string[];
  readonly disabled: readonly string[];
  readonly workspace: boolean;
};

export type UserPromptSettings = {
  readonly enabled: readonly string[];
  readonly disabled: readonly string[];
  readonly workspace: boolean;
};

export async function sessionConfigOf(env: SessionEnv, session: Session): Promise<SessionConfig> {
  return (await loadRunSettings(env, session)).config;
}

export async function effectiveCommandSettings(env: SessionEnv, session: Session): Promise<CommandSettings> {
  const commands = (await sessionConfigOf(env, session)).commands ?? {};
  return {
    enabled: commands.enabled ?? DEFAULT_COMMANDS_ENABLED,
    disabled: commands.disabled ?? DEFAULT_COMMANDS_DISABLED,
    workspace: commands.workspace ?? DEFAULT_COMMANDS_WORKSPACE,
  };
}

export async function effectiveUserPromptSettings(env: SessionEnv, session: Session): Promise<UserPromptSettings> {
  const prompts = (await sessionConfigOf(env, session)).userPrompts ?? {};
  return {
    enabled: prompts.enabled ?? DEFAULT_USER_PROMPTS_ENABLED,
    disabled: prompts.disabled ?? DEFAULT_USER_PROMPTS_DISABLED,
    workspace: prompts.workspace ?? DEFAULT_USER_PROMPTS_WORKSPACE,
  };
}

function withSourcedParts(message: AiMessage, kind: typeof TextSourceKind.Prompt | typeof TextSourceKind.Skill, blocks: readonly { readonly name: string; readonly text: string }[]): AiMessage {
  const parts = blocks.map((block) => ({ kind: "text" as const, text: block.text, source: { kind, name: block.name } }));
  const at = message.content.findLastIndex((part) => part.kind === "text") + 1;
  return AiMessageSchema.parse({ ...message, content: [...message.content.slice(0, at), ...parts, ...message.content.slice(at)] });
}

export const PromptExpansionKind = {
  Unchanged: "unchanged",
  Expanded: "expanded",
  Truncated: "truncated",
} as const;

export type PromptExpansionNote = { readonly name: string; readonly size: number; readonly argumentKeys: readonly string[] };
export type PromptBlock = { readonly name: string; readonly text: string };

export type PromptExpansion =
  | { readonly kind: typeof PromptExpansionKind.Unchanged; readonly unresolved: readonly string[] }
  | {
      readonly kind: typeof PromptExpansionKind.Expanded;
      readonly appendix: string;
      readonly blocks: readonly PromptBlock[];
      readonly prompts: readonly PromptExpansionNote[];
      readonly unresolved: readonly string[];
    }
  | {
      readonly kind: typeof PromptExpansionKind.Truncated;
      readonly appendix: string;
      readonly blocks: readonly PromptBlock[];
      readonly prompts: readonly PromptExpansionNote[];
      readonly omitted: readonly string[];
      readonly cut: readonly string[];
      readonly unresolved: readonly string[];
    };

const PROMPT_CUT_MARK = "\n[... cut: the prompt is longer than the room left]";
const promptBlockOf = (name: string, body: string): string => `\n\n[Prompt: ${name}]\n${body}\n[/Prompt]`;

export async function expandPromptMentions(
  text: string,
  bodyOf: (name: string, args: string) => Promise<PromptRendered | null> | PromptRendered | null,
  typed: readonly string[] = [],
): Promise<PromptExpansion> {
  const mentions = promptMentionsWithArguments(text);
  const typedNames = [...new Set(typed)];
  const wanted = [
    ...typedNames.map((name) => ({ name, arguments: mentions.find((one) => one.name === name)?.arguments ?? "" })),
    ...mentions.filter((one) => !typedNames.includes(one.name)),
  ];
  const unresolved: string[] = [];
  const known: { readonly name: string; readonly body: string; readonly argumentKeys: readonly string[] }[] = [];
  for (const { name, arguments: args } of wanted) {
    const rendered = await bodyOf(name, args);
    if (rendered === null) {
      if (typedNames.includes(name)) {
        unresolved.push(name);
      }
    } else {
      known.push({ name, body: rendered.body, argumentKeys: rendered.argumentKeys });
    }
  }
  if (known.length === 0) {
    return { kind: PromptExpansionKind.Unchanged, unresolved };
  }
  const omitted: string[] = known.slice(PROMPT_MENTION_LIMITS.prompts).map((one) => one.name);
  const cut: string[] = [];
  const prompts: PromptExpansionNote[] = [];
  const blocks: PromptBlock[] = [];
  let appendix = "";
  let room = PROMPT_MENTION_LIMITS.chars;
  for (const { name, body, argumentKeys } of known.slice(0, PROMPT_MENTION_LIMITS.prompts)) {
    let block = promptBlockOf(name, body);
    if (block.length > room) {
      const bare = promptBlockOf(name, "").length + PROMPT_CUT_MARK.length;
      if (room <= bare) {
        omitted.push(name);
        continue;
      }
      block = promptBlockOf(name, body.slice(0, room - bare) + PROMPT_CUT_MARK);
      cut.push(name);
    }
    appendix += block;
    blocks.push({ name, text: block });
    room -= block.length;
    prompts.push({ name, size: block.length, argumentKeys });
  }
  if (omitted.length === 0 && cut.length === 0) {
    return { kind: PromptExpansionKind.Expanded, appendix, blocks, prompts, unresolved };
  }
  const said = [...(omitted.length > 0 ? [`left out: ${omitted.join(", ")}`] : []), ...(cut.length > 0 ? [`cut: ${cut.join(", ")}`] : [])];
  const limited = `\n\n[Prompt mentions were limited (${said.join("; ")})]`;
  const last = blocks.pop();
  blocks.push(last === undefined ? { name: omitted[0] ?? "", text: limited } : { name: last.name, text: last.text + limited });
  return { kind: PromptExpansionKind.Truncated, appendix: `${appendix}${limited}`, blocks, prompts, omitted, cut, unresolved };
}

export type PromptMessage = {
  readonly message: AiMessage;
  readonly notes: readonly PromptExpansionNote[];
  readonly unresolved: readonly string[];
};

export async function expandPromptMessage(
  env: SessionEnv,
  session: Session,
  message: AiMessage,
  scan: string,
  typed: readonly string[] = [],
): Promise<PromptMessage> {
  if (env.commands === null || env.commands.promptBody === undefined) {
    return { message, notes: [], unresolved: [...new Set(typed)] };
  }
  const gate = env.commands;
  const expansion = await expandPromptMentions(scan, (name, args) => gate.promptBody!({ env, session, name, arguments: args }), typed);
  switch (expansion.kind) {
    case PromptExpansionKind.Unchanged:
      return { message, notes: [], unresolved: expansion.unresolved };
    case PromptExpansionKind.Expanded:
    case PromptExpansionKind.Truncated:
      return { message: withSourcedParts(message, TextSourceKind.Prompt, expansion.blocks), notes: expansion.prompts, unresolved: expansion.unresolved };
    default:
      return assertNever(expansion, "prompt expansion");
  }
}

export function emitPromptExpansion(env: SessionEnv, session: Session, note: PromptExpansionNote): void {
  if (env.hooks === null) {
    return;
  }
  const hooks = new TurnHooks({
    dispatcher: env.hooks,
    context: { sessionId: session.id, tenant: session.tenant, turnId: null },
    now: () => env.clock.now(),
  });
  hooks.emit(HookEvent.UserPromptExpansion, {
    name: note.name,
    kind: HookExpansionKind.Prompt,
    source: "user_prompts",
    size: note.size,
    argument_keys: [...note.argumentKeys],
  });
}

export const SkillExpansionKind = {
  Unchanged: "unchanged",
  Expanded: "expanded",
  Truncated: "truncated",
} as const;

export type SkillExpansionNote = { readonly name: string; readonly size: number };

export type SkillBlock = { readonly name: string; readonly text: string };

export type SkillExpansion =
  | { readonly kind: typeof SkillExpansionKind.Unchanged; readonly unresolved: readonly string[] }
  | {
      readonly kind: typeof SkillExpansionKind.Expanded;
      readonly appendix: string;
      readonly blocks: readonly SkillBlock[];
      readonly skills: readonly SkillExpansionNote[];
      readonly unresolved: readonly string[];
    }
  | {
      readonly kind: typeof SkillExpansionKind.Truncated;
      readonly appendix: string;
      readonly blocks: readonly SkillBlock[];
      readonly skills: readonly SkillExpansionNote[];
      readonly omitted: readonly string[];
      readonly cut: readonly string[];
      readonly unresolved: readonly string[];
    };

const CUT_MARK = "\n[... cut: the skill is longer than the room left]";

const blockOf = (name: string, body: string): string => `\n\n[Skill: ${name}]\n${body}\n[/Skill]`;

export function expandSkillMentions(text: string, bodyOf: (name: string, args: string) => string | null, typed: readonly string[] = []): SkillExpansion {
  const mentions = skillMentionsWithArguments(text);
  const typedNames = [...new Set(typed)];
  const wanted = [
    ...typedNames.map((name) => ({ name, arguments: mentions.find((one) => one.name === name)?.arguments ?? "" })),
    ...mentions.filter((one) => !typedNames.includes(one.name)),
  ];
  const unresolved: string[] = [];
  const known = wanted.flatMap(({ name, arguments: args }) => {
    const body = bodyOf(name, args);
    if (body === null && typedNames.includes(name)) {
      unresolved.push(name);
    }
    return body === null ? [] : [{ name, body }];
  });
  if (known.length === 0) {
    return { kind: SkillExpansionKind.Unchanged, unresolved };
  }
  const omitted: string[] = known.slice(SKILL_MENTION_LIMITS.skills).map((one) => one.name);
  const cut: string[] = [];
  const skills: SkillExpansionNote[] = [];
  const blocks: SkillBlock[] = [];
  let appendix = "";
  let room = SKILL_MENTION_LIMITS.chars;
  for (const { name, body } of known.slice(0, SKILL_MENTION_LIMITS.skills)) {
    let block = blockOf(name, body);
    if (block.length > room) {
      const bare = blockOf(name, "").length + CUT_MARK.length;
      if (room <= bare) {
        omitted.push(name);
        continue;
      }
      block = blockOf(name, body.slice(0, room - bare) + CUT_MARK);
      cut.push(name);
    }
    appendix += block;
    blocks.push({ name, text: block });
    room -= block.length;
    skills.push({ name, size: block.length });
  }
  if (omitted.length === 0 && cut.length === 0) {
    return { kind: SkillExpansionKind.Expanded, appendix, blocks, skills, unresolved };
  }
  const said = [...(omitted.length > 0 ? [`left out: ${omitted.join(", ")}`] : []), ...(cut.length > 0 ? [`cut: ${cut.join(", ")}`] : [])];
  const limited = `\n\n[Skill mentions were limited (${said.join("; ")})]`;
  const last = blocks.pop();
  blocks.push(last === undefined ? { name: omitted[0] ?? "", text: limited } : { name: last.name, text: last.text + limited });
  return { kind: SkillExpansionKind.Truncated, appendix: `${appendix}${limited}`, blocks, skills, omitted, cut, unresolved };
}

export type SkillMessage = { readonly message: AiMessage; readonly notes: readonly SkillExpansionNote[]; readonly unresolved: readonly string[] };

export function expandSkillMessage(env: SessionEnv, message: AiMessage, scan: string, sessionId: string, typed: readonly string[] = []): SkillMessage {
  if (env.commands === null) {
    return { message, notes: [], unresolved: [...new Set(typed)] };
  }
  const gate = env.commands;
  const expansion = expandSkillMentions(scan, (name, args) => gate.skillBody(name, { arguments: args, sessionId }), typed);
  switch (expansion.kind) {
    case SkillExpansionKind.Unchanged:
      return { message, notes: [], unresolved: expansion.unresolved };
    case SkillExpansionKind.Expanded:
    case SkillExpansionKind.Truncated:
      return { message: withSourcedParts(message, TextSourceKind.Skill, expansion.blocks), notes: expansion.skills, unresolved: expansion.unresolved };
    default:
      return assertNever(expansion, "skill expansion");
  }
}

export function emitSkillExpansion(env: SessionEnv, session: Session, note: SkillExpansionNote): void {
  if (env.hooks === null) {
    return;
  }
  const hooks = new TurnHooks({
    dispatcher: env.hooks,
    context: { sessionId: session.id, tenant: session.tenant, turnId: null },
    now: () => env.clock.now(),
  });
  hooks.emit(HookEvent.UserPromptExpansion, { name: note.name, kind: HookExpansionKind.Skill, source: "skills", size: note.size, argument_keys: [] });
}
