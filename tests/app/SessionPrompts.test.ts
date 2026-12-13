import { describe, expect, test } from "bun:test";

import { OPERATIONS } from "../../packages/core/src/operations/Names";
import { demoCatalogue } from "@agent-harness/app/demo/Operations";
import { findAspect, findOperation } from "@agent-harness/app/features/operations/Catalogue";
import type { OperationCatalogue } from "@agent-harness/app/features/operations/Catalogue";
import { checkTypePrompt, promptScopeOf, sourceOf, typePromptOf, typeTemplateOf } from "@agent-harness/app/features/settings/SessionPrompts";
import type { PromptSource } from "@agent-harness/app/features/settings/SessionPrompts";

// The pure part of the prompt rows of an operation card.

const catalogue = demoCatalogue() as unknown as OperationCatalogue;

test.each([
  [OPERATIONS["title.generate"].id, { aspect: "title" }],
  [OPERATIONS["summaries.turn"].id, { aspect: "summaries", operation: "turn" }],
])("a type keeps the prompt of %s on %j", (id, scope) => {
  const operation = findOperation(catalogue, id)!;
  expect(promptScopeOf(findAspect(catalogue, operation.aspect)!, operation)).toEqual(scope);
});

test.each<[string, unknown, { overridden: boolean; refused: string | null }, PromptSource]>([
  ["the type holds one", { template: "x" }, { overridden: true, refused: null }, "type"],
  ["a global file in use", undefined, { overridden: true, refused: null }, "global"],
  ["a global file refused is not in use, but is said", undefined, { overridden: false, refused: "bad" }, "refused"],
  ["nothing set", undefined, { overridden: false, refused: null }, "builtin"],
])("the source: %s", (_name, stored, row, expected) => {
  expect(sourceOf(stored, row)).toBe(expected);
});

test.each([
  ["a plain string", "plain", "plain"],
  ["an object", { name: "n", template: "t $a" }, "t $a"],
  ["nothing", undefined, null],
  ["an object without a text", { name: "n" }, null],
])("the text of a stored prompt: %s", (_name, stored, expected) => {
  expect(typeTemplateOf(stored)).toBe(expected);
});

test("a per-type prompt declares exactly the parameters of the built-in one", () => {
  const card = { description: "d", template: "b", parameters: [{ name: "a", required: true, description: "the a" }] };
  expect(typePromptOf("op_title", card, "use $a")).toEqual({ name: "op_title", description: "d", template: "use $a", parameters: card.parameters });
});

describe("checkTypePrompt", () => {
  test.each([
    ["every parameter used", "$a and ${b}", ["a", "b"], []],
    ["a parameter left out", "$a", ["a", "b"], ["The built-in prompt declares $b: use it."]],
    ["a name the built-in has not", "$a $z", ["a"], ["The built-in prompt has no $z: remove it."]],
    ["a literal dollar", "costs $$5", [], []],
    ["no text", "  ", [], ["The text is empty."]],
  ])("%s", (_name, text, builtin, expected) => {
    expect(checkTypePrompt(text, builtin)).toEqual(expected);
  });
});
