import type { CouncilHostBindings } from "@agent-harness/plugin-sdk";
export type { CouncilHostBindings } from "@agent-harness/plugin-sdk";
import { configureCouncilUiBindings, councilUiBindingValidators } from "./UiBindings";

const callable = (value: unknown): boolean => typeof value === "function";
const validators = {
  ...councilUiBindingValidators,
  AiAnswerSchema: (value: unknown): boolean => value !== null && typeof value === "object" && callable(Reflect.get(value, "parse")),
  answerResult: callable,
  checkAnswer: callable,
  deferred: callable,
  newId: callable,
} satisfies Record<keyof CouncilHostBindings, (value: unknown) => boolean>;
export const councilHostBindingNames = Object.freeze(Object.keys(validators) as (keyof CouncilHostBindings)[]);
let bindings: Readonly<CouncilHostBindings> | undefined;

/** Capture a complete set atomically; failed replacement keeps the current set. */
export function configureCouncilBindings(next: Readonly<CouncilHostBindings>): void {
  const captured = Object.fromEntries(councilHostBindingNames.map((name) => [name, next?.[name]]));
  for (const name of councilHostBindingNames) {
    if (!validators[name](captured[name])) throw new TypeError(`council: host binding '${name}' has an invalid shape`);
  }
  const validated = Object.freeze(captured) as unknown as Readonly<CouncilHostBindings>;
  configureCouncilUiBindings(validated);
  bindings = validated;
}

/** Called inside operations, never while importing a package entry. */
export function getCouncilBindings(): Readonly<CouncilHostBindings> {
  if (bindings === undefined) throw new Error("council: configureCouncilBindings must be called by the host before using host helpers");
  return bindings;
}
