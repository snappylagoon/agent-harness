/**
 * The message gate's part of the commands engine (docs/COMMANDS.md, "The message gate"): a message sent with `expandCommands` that
 * starts with `/name` is looked up by the host's resolver (`ICommandGate`, a port the host fills from the `commands` registry), and a
 * prompt command's expansion replaces the text before anything is stored. The session layer knows nothing of the registry, the
 * plugins or the templates: only this port and its answer, a union.
 */

import { AiMessageSchema, TextSourceKind, SKILL_MENTION_LIMITS, aiMessageText, assertNever, commandInvocation, skillMentionsWithArguments } from "@agent-harness/core";
import type { AiCaller, AiMessage, AiText } from "@agent-harness/core";
import { HookEvent, HookExpansionKind, TurnHooks } from "@agent-harness/agent";
import type { SessionConfig } from "./records/Settings";
import { DEFAULT_COMMANDS_DISABLED, DEFAULT_COMMANDS_ENABLED, DEFAULT_COMMANDS_WORKSPACE } from "./records/Settings";
import type { Session } from "./records/Session";
import { loadRunSettings } from "./services/TurnStart";
import type { SessionEnv } from "./services/Support";

/** What the gate answered for a message. */
export const CommandExpansionKind = {
  /** The text does not name a command the gate knows: the message goes on as it is (a typo of a slash, a path). */
  NotACommand: "not_a_command",
  /** A prompt command: `text` is what the model is sent. */
  Expanded: "expanded",
} as const;

/** What a recorded expansion says of itself: never the arguments' values, only their names. */
export type CommandExpansionNote = {
  readonly name: string;
  /** The registry the command came from (`commands`). */
  readonly source: string;
  readonly argumentKeys: readonly string[];
};

export type CommandExpansion =
  | { readonly kind: typeof CommandExpansionKind.NotACommand }
  | ({ readonly kind: typeof CommandExpansionKind.Expanded; readonly text: string } & CommandExpansionNote);

/**
 * The port: asked with the typed text. It answers `not_a_command` for a name no command has, and refuses (a `SessionRefused`,
 * `SessionForbidden` or `SessionNotFound` with a `command_*` code) for a command that is off, forbidden, wrongly called, one that
 * asks for confirmation (a send has no one to ask) or one that is not a prompt.
 */
export interface ICommandGate {
  expand(input: { readonly env: SessionEnv; readonly session: Session; readonly caller: AiCaller; readonly text: string }): Promise<CommandExpansion>;
  /** The rendered body of the registered skill `name` (rendered with no inputs); null when there is none or it cannot be rendered without inputs. */
  skillBody(name: string, mention?: { readonly arguments: string; readonly sessionId: string }): string | null;
}

/** What a session's effective settings say of its commands (the type's layer, then the session's): which are on, and whether a working folder's are. */
export type CommandSettings = {
  readonly enabled: readonly string[];
  readonly disabled: readonly string[];
  readonly workspace: boolean;
};

/** The settings a session runs with: its type's layer under its own. */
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

/**
 * The two text parts a prompt command is stored as, in this order: the line typed (`command_line`: shown, never sent) and the expansion
 * (`command`: sent, never shown). The model reads the expansion only, so what it reads is what it read when the expansion replaced the line.
 */
export function commandParts(typed: string, name: string, expansion: string): readonly [AiText, AiText] {
  return [
    { kind: "text", text: typed, source: { kind: TextSourceKind.CommandLine, name } },
    { kind: "text", text: expansion, source: { kind: TextSourceKind.Command, name } },
  ];
}

/** The message with its first text part replaced by the two parts of a command (other text parts go; files stay where they were). */
export function withCommandParts(message: AiMessage, typed: string, name: string, expansion: string): AiMessage {
  const at = message.content.findIndex((part) => part.kind === "text");
  const parts = commandParts(typed, name, expansion);
  const kept = message.content.flatMap((part, index): AiMessage["content"] => (index === at ? [...parts] : part.kind !== "text" ? [part] : []));
  return AiMessageSchema.parse({ ...message, content: at < 0 ? [...parts, ...kept] : kept });
}

/** The message with one text part per skill block right after its last text part (the typed text), each with its typed source: the typed text stays as it was. */
function withSkillParts(message: AiMessage, blocks: readonly SkillBlock[]): AiMessage {
  const parts = blocks.map((block) => ({ kind: "text" as const, text: block.text, source: { kind: TextSourceKind.Skill, name: block.name } }));
  const at = message.content.findLastIndex((part) => part.kind === "text") + 1;
  return AiMessageSchema.parse({ ...message, content: [...message.content.slice(0, at), ...parts, ...message.content.slice(at)] });
}

/** The message after the gate, and what it expanded (null: nothing). Without a gate, or without a slash, the message is returned as it is. */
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

/** `user_prompt_expansion` with `kind: command`: a command became the text of a message. Observe only, queued; nothing without hooks. */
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

// ── skill mentions ($name) ──────────────────────────────────────────────────────────────────────────────────────────

/** What expanding the `$skill` mentions of a message came to (docs/COMMANDS.md, "Skill mentions"). */
export const SkillExpansionKind = {
  /** No mention names a registered skill: the message is as typed. */
  Unchanged: "unchanged",
  /** Every skill mentioned (up to the limits) is appended whole. */
  Expanded: "expanded",
  /** The limits held something back: `omitted` skills were not appended, `cut` bodies were shortened; the appendix says so. */
  Truncated: "truncated",
} as const;

/** What a recorded skill expansion says of itself: the name and the size of what was appended (never more). */
export type SkillExpansionNote = { readonly name: string; readonly size: number };

/** One skill's block as appended: the wrapper text, whole (the limit note of a truncated expansion ends the last one). */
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

/**
 * The skills `text` mentions that `bodyOf` knows, as the block appended to the message: each distinct skill once, in the order
 * mentioned, at most `SKILL_MENTION_LIMITS.skills` of them and `SKILL_MENTION_LIMITS.chars` characters of blocks in all. A name
 * `bodyOf` does not know stays literal in the text and is not counted.
 *
 * `typed` are the skills a client named as references (pills): they come first, then the text's mentions, each name once (a typed
 * skill takes the arguments the text gives it). A typed name `bodyOf` does not know is `unresolved`; a text-only one never is.
 */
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
  // the note ends the last block; with no block at all (every skill left out) it stands for the first name left out
  const last = blocks.pop();
  blocks.push(last === undefined ? { name: omitted[0] ?? "", text: limited } : { name: last.name, text: last.text + limited });
  return { kind: SkillExpansionKind.Truncated, appendix: `${appendix}${limited}`, blocks, skills, omitted, cut, unresolved };
}

/** What expanding the skills of a message made: the message, the skills appended, and the typed skills nothing resolved. */
export type SkillMessage = { readonly message: AiMessage; readonly notes: readonly SkillExpansionNote[]; readonly unresolved: readonly string[] };

/**
 * The message with the skill blocks its mentions name appended (`scan` is the text read for mentions: what was typed; `typed`
 * the skill names of its references), and what was appended.
 */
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

/** `user_prompt_expansion` with `kind: skill`: a skill's body was appended to a message. Observe only, queued; nothing without hooks. */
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
