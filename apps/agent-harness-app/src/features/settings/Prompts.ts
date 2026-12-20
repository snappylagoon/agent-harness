
import type { MethodResult } from "@agent-harness/client-sdk";

export type PromptParameter = PromptCard["parameters"][number];

export function legendOf(parameters: readonly PromptParameter[]): string[] {
  return parameters.map((parameter) => `$${parameter.name} ${parameter.required ? "required" : "optional"}${parameter.description === "" ? "" : `: ${parameter.description}`}`);
}

const FENCE = /^---[ \t]*$/;
const DECLARED = /^\s*(?:-\s+)?name:\s*["']?([A-Za-z_]\w*)["']?\s*$/;
const USE = /\$(?:\$|([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g;

export function splitPrompt(text: string): { readonly declared: string[]; readonly body: string } | null {
  const lines = text.split(/\r?\n/);
  if (!FENCE.test(lines[0] ?? "")) {
    return null;
  }
  const end = lines.findIndex((line, at) => at > 0 && FENCE.test(line));
  if (end < 0) {
    return null;
  }
  const declared = lines.slice(1, end).flatMap((line) => DECLARED.exec(line)?.[1] ?? []);
  return { declared, body: lines.slice(end + 1).join("\n") };
}

export function usedNames(body: string): string[] {
  return [...new Set([...body.matchAll(USE)].flatMap((match) => match[1] ?? match[2] ?? []))];
}

const quoted = (names: readonly string[]): string => names.map((name) => `$${name}`).join(", ");

export function checkPrompt(text: string, builtin: readonly string[]): string[] {
  const split = splitPrompt(text);
  if (split === null) {
    return ["The file must start with a front matter between two --- lines."];
  }
  const used = usedNames(split.body);
  const problems: string[] = [];
  const undeclared = used.filter((name) => !split.declared.includes(name));
  if (undeclared.length > 0) {
    problems.push(`Used but not declared: ${quoted(undeclared)}.`);
  }
  const unused = split.declared.filter((name) => !used.includes(name));
  if (unused.length > 0) {
    problems.push(`Declared but not used: ${quoted(unused)}.`);
  }
  const missing = builtin.filter((name) => !split.declared.includes(name));
  const added = split.declared.filter((name) => !builtin.includes(name));
  if (missing.length > 0) {
    problems.push(`The built-in prompt declares ${quoted(missing)}: keep it.`);
  }
  if (added.length > 0) {
    problems.push(`The built-in prompt has no ${quoted(added)}: remove it.`);
  }
  return problems;
}

export type PromptRow = MethodResult<"prompts.list">["items"][number];
export type PromptDetail = MethodResult<"prompts.get">;
export type PromptCard = PromptDetail["builtin"];
