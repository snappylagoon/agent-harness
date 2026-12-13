import { describe, expect, test } from "bun:test";

import { checkPrompt, legendOf, usedNames } from "@agent-harness/app/features/settings/Prompts";

const file = (declared: string[], body: string): string => `---\ndescription: "d"\nparameters:\n${declared.map((name) => `  - name: ${name}\n    required: true\n    description: ""\n`).join("")}---\n${body}`;

describe("checkPrompt", () => {
  test.each([
    ["the same names, both forms", file(["a", "b"], "use $a and ${b}x"), ["a", "b"], []],
    ["a dollar sign is literal as $$", file(["a"], "costs $$5, $a"), ["a"], []],
    ["a name used and not declared", file(["a"], "$a $c"), ["a"], ["Used but not declared: $c."]],
    ["a name declared and not used", file(["a", "b"], "$a"), ["a", "b"], ["Declared but not used: $b."]],
    ["a built-in name dropped", file([], "plain"), ["a"], ["The built-in prompt declares $a: keep it."]],
    ["a name the built-in has not", file(["z"], "$z"), [], ["The built-in prompt has no $z: remove it."]],
    ["no front matter", "just text", [], ["The file must start with a front matter between two --- lines."]],
    ["front matter never closed", "---\nname: a\n", [], ["The file must start with a front matter between two --- lines."]],
  ])("%s", (_name, text, builtin, expected) => {
    expect(checkPrompt(text, builtin)).toEqual(expected);
  });

  test("usedNames lists each name once, in order, and skips $$", () => {
    expect(usedNames("$b ${a} $b $$c")).toEqual(["b", "a"]);
  });
});

test("the legend names each parameter, required or optional, with its help", () => {
  expect(legendOf([{ name: "max_words", required: true, description: "the most words" }, { name: "x", required: false, description: "" }])).toEqual(["$max_words required: the most words", "$x optional"]);
});
