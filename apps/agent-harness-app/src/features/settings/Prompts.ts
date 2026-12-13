// The pure part of the prompt editors (docs/APP.md, "Sessions: Operations"): the legend of its parameters, and the live check of the text being edited.
// The check mirrors the host's: it only tells the person early what the host would refuse, and the host stays the judge.

import type { MethodResult } from "@agent-harness/client-sdk";

export type PromptParameter = PromptCard["parameters"][number];

/** One line per parameter: `$max_words required: the most words the answer may have`. */
export function legendOf(parameters: readonly PromptParameter[]): string[] {
  return parameters.map((parameter) => `$${parameter.name} ${parameter.required ? "required" : "optional"}${parameter.description === "" ? "" : `: ${parameter.description}`}`);
}

const FENCE = /^---[ \t]*$/;
const DECLARED = /^\s*(?:-\s+)?name:\s*["']?([A-Za-z_]\w*)["']?\s*$/;
// `$$` is a literal dollar; `$name` and `${name}` use a parameter
const USE = /\$(?:\$|([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g;

/** The names a file declares in its front matter and the body after it; `null` when the front matter is not there or not closed. */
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

/** The parameters a body uses, in order of first use, once each. */
export function usedNames(body: string): string[] {
  return [...new Set([...body.matchAll(USE)].flatMap((match) => match[1] ?? match[2] ?? []))];
}

const quoted = (names: readonly string[]): string => names.map((name) => `$${name}`).join(", ");

/** What is wrong with the text, one message each; empty when the host would accept it. `builtin` are the names of the built-in prompt's parameters. */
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
