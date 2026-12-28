import type { CouncilHostBindings } from "@agent-harness/plugin-sdk";

/** Only browser-safe values used by Council schemas and UI policies. */
export type CouncilUiBindings = Pick<CouncilHostBindings,
  | "BuiltinTool" | "AI_REASONING_EFFORTS" | "aiReasoningEffortOf"
  | "canonicalAgentId" | "ContextReferenceKind" | "HARNESS_IDS"
  | "HARNESS_NAME" | "ISSUE_READ" | "SKILLS_TOOL"
>;

const callable = (value: unknown): boolean => typeof value === "function";
const text = (value: unknown): boolean => typeof value === "string" && value.length > 0;
const fields = (...names: string[]) => (value: unknown): boolean =>
  value !== null && typeof value === "object" && names.every(name => text(Reflect.get(value, name)));
export const councilUiBindingValidators = {
  BuiltinTool: fields("FileRead", "Glob", "Grep"),
  AI_REASONING_EFFORTS: (value: unknown): boolean => Array.isArray(value) && value.length > 0 && value.every(text),
  aiReasoningEffortOf: callable,
  canonicalAgentId: callable,
  ContextReferenceKind: fields("Skill", "File", "Folder"),
  HARNESS_IDS: (value: unknown): boolean => Array.isArray(value) && value.length > 0 && value.every(text),
  HARNESS_NAME: text,
  ISSUE_READ: text,
  SKILLS_TOOL: text,
} satisfies Record<keyof CouncilUiBindings, (value: unknown) => boolean>;
const bindingNames = Object.keys(councilUiBindingValidators) as (keyof CouncilUiBindings)[];
let bindings: Readonly<CouncilUiBindings> | undefined;

/** Capture the complete UI subset atomically, retaining original value identities. */
export function configureCouncilUiBindings(next: Readonly<CouncilUiBindings>): void {
  const captured = Object.fromEntries(bindingNames.map((name) => [name, next?.[name]]));
  for (const name of bindingNames) {
    if (!councilUiBindingValidators[name](captured[name])) throw new TypeError(`council: UI binding '${name}' has an invalid shape`);
  }
  bindings = Object.freeze(captured) as unknown as Readonly<CouncilUiBindings>;
}

/** Called lazily; importing /Ui never needs host configuration. */
export function getCouncilUiBindings(): Readonly<CouncilUiBindings> {
  if (bindings === undefined) throw new Error("council: configureCouncilUiBindings or configureCouncilBindings must be called before using UI helpers");
  return bindings;
}
