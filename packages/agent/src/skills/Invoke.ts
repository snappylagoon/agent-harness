import { aiSkillRender } from "./Skill";
import type { AiSkill } from "./Skill";

/**
 * Invoking a skill: its rendered body with the arguments of the call substituted (docs/specs/SKILLS_AND_MARKETPLACE_PLAN.md, S2), as Claude Code does.
 *
 * - `$ARGUMENTS` is the text of the arguments as typed; `$ARGUMENTS[N]` and `$N` are its words (unquoted), counted from 0.
 * - `${CLAUDE_SKILL_DIR}` is the skill's folder; `${CLAUDE_SESSION_ID}` the session (left as written when the caller has none).
 * - One pass: what a value contains is never expanded again, so an argument cannot smuggle a placeholder in.
 * - A skill that declares `parameters` (a template) is given the words in the order of its declaration, and its `$name` placeholders are the
 *   render's, as before; the substitutions above then run over the result.
 * - A forked skill (`context: fork`) is sent as a task for the `delegate` tool, as `/delegate` sends one: the body then reports back through the lead.
 * - Dynamic context (S7): `!`command`` in the body, or a fenced block that opens with three backticks and `!`, is replaced by the output of `shell` before the
 *   body is sent. The command is the text as written: only `${CLAUDE_SKILL_DIR}` and `${CLAUDE_SESSION_ID}` are filled in, never an argument, so what a
 *   person types cannot reach the command. With no `shell` (the default) nothing runs and the body says so.
 * - With `appendArguments`, arguments that no placeholder took are added at the end as `ARGUMENTS: <text>` (what a `/name args` does).
 */

export interface ISkillInvocation {
  /** The text after the name, as typed. */
  readonly arguments?: string;
  readonly sessionId?: string;
  readonly appendArguments?: boolean;
  /** Runs one dynamic command and returns its output; it throws to refuse. Left out: dynamic commands are not run. */
  readonly shell?: SkillShell;
}

/** What runs a skill's dynamic command: the command as written, in `cwd` (the skill's folder). */
export type SkillShell = (command: string, cwd: string) => string;

/** The words of `text`, split on spaces; a word in single or double quotes keeps its spaces. */
export function skillArgumentWords(text: string): string[] {
  const words: string[] = [];
  for (const match of text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    words.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return words;
}

/** An inline `!`command`` or a fenced block that opens with three backticks and `!`. */

const DYNAMIC = /```!\r?\n([\s\S]*?)\r?\n```|!`([^`\n]+)`/g;

const TOKEN =/\$\{(CLAUDE_SKILL_DIR|CLAUDE_SESSION_ID)\}|\$ARGUMENTS\[(\d+)\]|\$ARGUMENTS|\$(\d+)/g;

/** The body of `skill` for one invocation. A template skill that needs a parameter the words do not fill throws `AiPromptError`. */
export function aiSkillInvoke(skill: AiSkill, invocation: ISkillInvocation = {}): string {
  const raw = (invocation.arguments ?? "").trim();
  const words = skillArgumentWords(raw);
  const inputs = Object.fromEntries(skill.parameters.flatMap((parameter, index) => (words[index] === undefined ? [] : [[parameter.name, words[index]] as const])));
  let taken = false;
  const variableOf = (name: string, whole: string): string => (name === "CLAUDE_SKILL_DIR" ? skill.directory : (invocation.sessionId ?? whole));
  const substituted = (part: string): string =>
    part.replace(TOKEN, (whole, variable: string | undefined, indexed: string | undefined, bare: string | undefined) => {
      if (variable !== undefined) {
        return variableOf(variable, whole);
      }
      taken = true;
      const index = indexed ?? bare;
      return index === undefined ? raw : (words[Number(index)] ?? "");
    });
  const rendered = aiSkillRender(skill, inputs);
  let text = "";
  let at = 0;
  for (const match of rendered.matchAll(DYNAMIC)) {
    text += substituted(rendered.slice(at, match.index));
    text += ranCommand((match[1] ?? match[2] ?? "").trim(), skill, invocation, variableOf);
    at = (match.index ?? 0) + match[0].length;
  }
  text += substituted(rendered.slice(at));
  const body = invocation.appendArguments === true && raw !== "" && !taken ? `${text}\n\nARGUMENTS: ${raw}` : text;
  return skill.forked ? forkedTask(skill, body) : body;
}

/** The message a forked skill becomes: the instruction `/delegate` gives, naming the sub-agent when the skill does. */
function forkedTask(skill: AiSkill, body: string): string {
  const who = skill.agent === null ? "the sub-agent that fits it best" : `the sub-agent "${skill.agent}"`;
  return `Delegate the following task to ${who} (use its delegate tool), then report what it found.\n\nTask (the skill ${skill.name}):\n${body}`;
}

/** The output of one dynamic command, or a line that says why there is none: the model is told, never left to guess. */
function ranCommand(command: string, skill: AiSkill, invocation: ISkillInvocation, variableOf: (name: string, whole: string) => string): string {
  if (invocation.shell === undefined) {
    return `[command not run, dynamic commands are off: ${command}]`;
  }
  const own = command.replace(/\$\{(CLAUDE_SKILL_DIR|CLAUDE_SESSION_ID)\}/g, (whole, name: string) => variableOf(name, whole));
  try {
    return invocation.shell(own, skill.directory).trim();
  } catch (error) {
    return `[command not run: ${error instanceof Error ? error.message : String(error)}]`;
  }
}
