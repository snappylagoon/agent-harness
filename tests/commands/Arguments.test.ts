import { describe, expect, test } from "bun:test";

import type { ICommandArgument, ICommandEntry } from "@agent-harness/kernel";
import { ArgumentProblemKind, ParsedKind, expandTemplate, parseArgumentObject, parseArguments } from "@agent-harness/plugin-commands";

// The text after /name against the declaration of the command, and the template a prompt command expands (docs/COMMANDS.md, "Arguments", "Templates").

const arg = (name: string, type: ICommandArgument["type"] = "string", required = false, choices?: readonly string[]): ICommandArgument => ({ name, description: "", required, type, ...(choices === undefined ? {} : { choices }) });
const entry = (args: readonly ICommandArgument[], kind: ICommandEntry["kind"] = "action"): Pick<ICommandEntry, "arguments" | "kind" | "argumentHint"> => ({ kind, arguments: args });

const valuesOf = (declared: readonly ICommandArgument[], raw: string) => {
  const parsed = parseArguments(entry(declared), raw);
  return parsed.kind === ParsedKind.Parsed ? parsed.values : parsed.problems.map((problem) => problem.kind);
};

describe("parsing the text after the name", () => {
  const title = [arg("title")];
  const two = [arg("file", "string", true), arg("note")];
  test.each([
    ["the last string argument takes the rest of the line", title, "My new title", { title: "My new title" }],
    ["one quoted word is unquoted", title, '"My new title"', { title: "My new title" }],
    ["a quote inside the rest stays text", title, `don't "stop" now`, { title: `don't "stop" now` }],
    ["positional words fill the arguments in order", two, "a.txt keep this", { file: "a.txt", note: "keep this" }],
    ["a word named by its argument fills it", two, 'note="two words" file=a.txt', { file: "a.txt", note: "two words" }],
    ["a key that names no argument is ordinary text", title, "env=prod", { title: "env=prod" }],
    ["an optional argument may be left out", [arg("title")], "", {}],
    ["a number is a number", [arg("n", "number")], "12", { n: 12 }],
    ["a boolean reads yes, on, 1 and true", [arg("on", "boolean")], "YES", { on: true }],
    ["an enum is matched without case and answered as declared", [arg("mode", "enum", false, ["light", "dark"])], "Dark", { mode: "dark" }],
  ])("%s", (_what, declared, raw, expected) => {
    expect(valuesOf(declared, raw)).toEqual(expected);
  });

  test.each([
    ["a required argument that is missing", two, "", [ArgumentProblemKind.Missing]],
    ["a word too many for arguments that take no rest", [arg("n", "number")], "1 2", [ArgumentProblemKind.Unexpected]],
    ["a number that is not one", [arg("n", "number")], "twelve", [ArgumentProblemKind.NotANumber]],
    ["a boolean that is not one", [arg("on", "boolean")], "maybe", [ArgumentProblemKind.NotABoolean]],
    ["an enum value that is not offered", [arg("mode", "enum", false, ["light", "dark"])], "blue", [ArgumentProblemKind.NotAChoice]],
    ["a quote that is not closed", [arg("title")], '"open', [ArgumentProblemKind.UnterminatedQuote]],
    ["text for a command that takes none", [], "x", [ArgumentProblemKind.Unexpected]],
  ])("is refused with the hint: %s", (_what, declared, raw, kinds) => {
    expect(valuesOf(declared, raw)).toEqual(kinds);
  });

  test("a prompt command with no declaration takes free text (it goes to $ARGUMENTS)", () => {
    expect(parseArguments(entry([], "prompt"), "look at src").kind).toBe(ParsedKind.Parsed);
  });

  test("the hint names what to type", () => {
    const parsed = parseArguments(entry(two), "");
    expect(parsed.kind === ParsedKind.Invalid && parsed.problems[0]).toMatchObject({ hint: "<file> [note]" });
  });

  test.each([
    ["by name", { file: "a.txt" }, { file: "a.txt" }],
    ["an argument that is not declared", { nope: 1 }, [ArgumentProblemKind.Unknown, ArgumentProblemKind.Missing]],
    ["a value that is not a scalar", { file: { a: 1 } }, [ArgumentProblemKind.NotAScalar]],
  ])("arguments given as an object: %s", (_what, given, expected) => {
    const parsed = parseArgumentObject(entry(two), given);
    expect(parsed.kind === ParsedKind.Parsed ? parsed.values : parsed.problems.map((problem) => problem.kind)).toEqual(expected);
  });
});

describe("expanding a template", () => {
  const input = { raw: "src/a.ts the parser", words: ["src/a.ts", "the", "parser"], values: { file: "src/a.ts", focus: "the parser" }, declared: ["file", "focus", "empty"] };
  test.each([
    ["$ARGUMENTS is the text as typed", "Look: $ARGUMENTS", "Look: src/a.ts the parser"],
    ["$1 to $9 are the words, and a missing one is empty", "$1|$3|$4", "src/a.ts|parser|"],
    ["$name is a declared argument, empty when it was left out", "$file|$focus|$empty|", "src/a.ts|the parser||"],
    ["a $word that is no argument stays as written", "$HOME $unknown", "$HOME $unknown"],
    ["$$ is a dollar sign", "costs $$5", "costs $5"],
    ["what a value holds is not expanded again", "$focus", "the parser"],
  ])("%s", (_what, template, expected) => {
    expect(expandTemplate(template, input)).toBe(expected);
  });

  test("an argument cannot smuggle a placeholder in", () => {
    expect(expandTemplate("$focus", { ...input, values: { focus: "$ARGUMENTS $1" } })).toBe("$ARGUMENTS $1");
  });
});
