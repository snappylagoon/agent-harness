// The pure part of the prompt rows of an operation card (docs/APP.md, "Sessions: Operations"): which operation reads which prompt, where its text comes from
// (the type's own, the global file, the built-in) and the per-type text written into the type's settings. The host stays the judge of what a type may store; the check
// here only says early what it would refuse.

import type { CatalogueAspect, CatalogueOperation } from "../operations/Catalogue";
import type { OperationScope } from "../operations/Settings";
import { usedNames } from "./Prompts";
import type { PromptCard } from "./Prompts";
import type { Dict } from "./TypeSettings";

/** Where in a type's operations the prompt of an operation lives: on its aspect when the aspect has one operation, else on the operation's own entry (`operations.<aspect>.operations.<operation>.prompt`). */
export const promptScopeOf = (aspect: CatalogueAspect, operation: CatalogueOperation): OperationScope =>
  aspect.operations.length === 1 ? { aspect: aspect.id } : { aspect: aspect.id, operation: operation.operation };

export const PROMPT_SOURCE_LABEL = { builtin: "Built-in", global: "Global file", refused: "Global file refused", type: "Set for this type" } as const;
export type PromptSource = keyof typeof PROMPT_SOURCE_LABEL;

/** The layer a prompt is read from: the type's own value, else the global file (a refused one is not in use, the built-in text is), else the built-in text. */
export function sourceOf(stored: unknown, row: { readonly overridden: boolean; readonly refused: string | null }): PromptSource {
  return stored !== undefined ? "type" : row.refused !== null ? "refused" : row.overridden ? "global" : "builtin";
}

/** The text of a per-type prompt: the string itself, or the template of the object; `null` when the type holds none. */
export function typeTemplateOf(stored: unknown): string | null {
  if (typeof stored === "string") {
    return stored;
  }
  const template = typeof stored === "object" && stored !== null ? (stored as Dict)["template"] : undefined;
  return typeof template === "string" ? template : null;
}

/** The per-type prompt as the settings store it: an object that declares exactly the parameters of the built-in prompt `card`. */
export function typePromptOf(id: string, card: PromptCard, template: string): Dict {
  return { name: id, description: card.description, template, parameters: card.parameters.map((parameter) => ({ ...parameter })) };
}

const quoted = (names: readonly string[]): string => names.map((name) => `$${name}`).join(", ");

/** What is wrong with the text of a per-type prompt, one message each: it must use every parameter of the built-in prompt and no other. `builtin` are their names. */
export function checkTypePrompt(template: string, builtin: readonly string[]): string[] {
  if (template.trim() === "") {
    return ["The text is empty."];
  }
  const used = usedNames(template);
  const problems: string[] = [];
  const missing = builtin.filter((name) => !used.includes(name));
  const added = used.filter((name) => !builtin.includes(name));
  if (missing.length > 0) {
    problems.push(`The built-in prompt declares ${quoted(missing)}: use it.`);
  }
  if (added.length > 0) {
    problems.push(`The built-in prompt has no ${quoted(added)}: remove it.`);
  }
  return problems;
}
