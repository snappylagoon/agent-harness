
import { AiMessageSchema, TextSourceKind, SKILL_MENTION_LIMITS, aiMessageText, assertNever, commandInvocation, skillMentionsWithArguments } from "@agent-harness/core";
import type { AiCaller, AiMessage, AiText } from "@agent-harness/core";
import { HookEvent, HookExpansionKind, TurnHooks } from "@agent-harness/agent";
import type { SessionConfig } from "./records/Settings";
import { DEFAULT_COMMANDS_DISABLED, DEFAULT_COMMANDS_ENABLED, DEFAULT_COMMANDS_WORKSPACE } from "./records/Settings";
import type { Session } from "./records/Session";
import { loadRunSettings } from "./services/TurnStart";
import type { SessionEnv } from "./services/Support";

export const CommandExpansionKind = {
  NotACommand: "not_a_command",
  Expanded: "expanded",
} as const;

export type CommandExpansionNote = {
  readonly name: string;
  readonly source: string;
  readonly argumentKeys: readonly string[];
};

export type CommandExpansion =
  | { readonly kind: typeof CommandExpansionKind.NotACommand }
  | ({ readonly kind: typeof CommandExpansionKind.Expanded; readonly text: string } & CommandExpansionNote);

export interface ICommandGate {
  expand(input: { readonly env: SessionEnv; readonly session: Session; readonly caller: AiCaller; readonly text: string }): Promise<CommandExpansion>;
  skillBody(name: string, mention?: { readonly arguments: string; readonly sessionId: string }): string | null;
}

export type CommandSettings = {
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

export function commandParts(typed: string, name: string, expansion: string): readonly [AiText, AiText] {
  return [
    { kind: "text", text: typed, source: { kind: TextSourceKind.CommandLine, name } },
    { kind: "text", text: expansion, source: { kind: TextSourceKind.Command, name } },
  ];
}

export function withCommandParts(message: AiMessage, typed: string, name: string, expansion: string): AiMessage {
  const at = message.content.findIndex((part) => part.kind === "text");
  const parts = commandParts(typed, name, expansion);
  const kept = message.content.flatMap((part, index): AiMessage["content"] => (index === at ? [...parts] : part.kind !== "text" ? [part] : []));
  return AiMessageSchema.parse({ ...message, content: at < 0 ? [...parts, ...kept] : kept });
}

function withSkillParts(message: AiMessage, blocks: readonly SkillBlock[]): AiMessage {
  const parts = blocks.map((block) => ({ kind: "text" as const, text: block.text, source: { kind: TextSourceKind.Skill, name: block.name } }));
  const at = message.content.findLastIndex((part) => part.kind === "text") + 1;
  return AiMessageSchema.parse({ ...message, content: [...message.content.slice(0, at), ...parts, ...message.content.slice(at)] });
}

export async function expandCommandMessage(
  env: SessionEnv,
  session: Session,
  message: AiMessage,
  caller: AiCaller,
): Promise<{ readonly message: AiMessage; readonly note: CommandExpansionNote | null }> {
  const text = aiMessageText(message);
  if (env.commands === null || commandInvocation(text) === null) {
    return { message, note: null };
  }
  const answer = await env.commands.expand({ env, session, caller, text });
  switch (answer.kind) {
    case CommandExpansionKind.NotACommand:
      return { message, note: null };
    case CommandExpansionKind.Expanded:
      return { message: withCommandParts(message, text, answer.name, answer.text), note: { name: answer.name, source: answer.source, argumentKeys: answer.argumentKeys } };
    default:
      return assertNever(answer, "command expansion");
  }
}

export function emitCommandExpansion(env: SessionEnv, session: Session, note: CommandExpansionNote, size: number): void {
  if (env.hooks === null) {
    return;
  }
  const hooks = new TurnHooks({
    dispatcher: env.hooks,
    context: { sessionId: session.id, tenant: session.tenant, turnId: null },
    now: () => env.clock.now(),
  });
  hooks.emit(HookEvent.UserPromptExpansion, { name: note.name, kind: HookExpansionKind.Command, source: note.source, size, argument_keys: [...note.argumentKeys] });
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
  | { readonly kind: typeof SkillExpansionKind.Expanded; readonly appendix: string; readonly blocks: readonly SkillBlock[]; readonly skills: readonly SkillExpansionNote[]; readonly unresolved: readonly string[] }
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
      return { message: withSkillParts(message, expansion.blocks), notes: expansion.skills, unresolved: expansion.unresolved };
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
