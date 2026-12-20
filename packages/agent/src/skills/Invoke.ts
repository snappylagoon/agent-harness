import { aiSkillRender } from "./Skill";
import type { AiSkill } from "./Skill";


export interface ISkillInvocation {
  readonly arguments?: string;
  readonly sessionId?: string;
  readonly appendArguments?: boolean;
  readonly shell?: SkillShell;
}

export type SkillShell = (command: string, cwd: string) => string;

export function skillArgumentWords(text: string): string[] {
  const words: string[] = [];
  for (const match of text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    words.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return words;
}


const DYNAMIC = /```!\r?\n([\s\S]*?)\r?\n```|!`([^`\n]+)`/g;

const TOKEN =/\$\{(CLAUDE_SKILL_DIR|CLAUDE_SESSION_ID)\}|\$ARGUMENTS\[(\d+)\]|\$ARGUMENTS|\$(\d+)/g;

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

function forkedTask(skill: AiSkill, body: string): string {
  const who = skill.agent === null ? "the sub-agent that fits it best" : `the sub-agent "${skill.agent}"`;
  return `Delegate the following task to ${who} (use its delegate tool), then report what it found.\n\nTask (the skill ${skill.name}):\n${body}`;
}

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
