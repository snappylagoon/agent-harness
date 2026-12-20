
import type { CatalogueAspect, CatalogueOperation } from "../operations/Catalogue";
import type { OperationScope } from "../operations/Settings";
import { usedNames } from "./Prompts";
import type { PromptCard } from "./Prompts";
import type { Dict } from "./TypeSettings";

export const promptScopeOf = (aspect: CatalogueAspect, operation: CatalogueOperation): OperationScope =>
  aspect.operations.length === 1 ? { aspect: aspect.id } : { aspect: aspect.id, operation: operation.operation };

export const PROMPT_SOURCE_LABEL = { builtin: "Built-in", global: "Global file", refused: "Global file refused", type: "Set for this type" } as const;
export type PromptSource = keyof typeof PROMPT_SOURCE_LABEL;

export function sourceOf(stored: unknown, row: { readonly overridden: boolean; readonly refused: string | null }): PromptSource {
  return stored !== undefined ? "type" : row.refused !== null ? "refused" : row.overridden ? "global" : "builtin";
}

export function typeTemplateOf(stored: unknown): string | null {
  if (typeof stored === "string") {
    return stored;
  }
  const template = typeof stored === "object" && stored !== null ? (stored as Dict)["template"] : undefined;
  return typeof template === "string" ? template : null;
}

export function typePromptOf(id: string, card: PromptCard, template: string): Dict {
  return { name: id, description: card.description, template, parameters: card.parameters.map((parameter) => ({ ...parameter })) };
}

const quoted = (names: readonly string[]): string => names.map((name) => `$${name}`).join(", ");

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
