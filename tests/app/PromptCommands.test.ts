import { describe, expect, test } from "bun:test";

import { NEW_ARGUMENT, NEW_PROMPT, checkPrompt, checkPromptText, duplicateOf, namedPlaceholders, parsePrompt, serializePrompt, visiblePrompts } from "@agent-harness/app/features/settings/PromptCommands";
import type { PromptForm, PromptRow } from "@agent-harness/app/features/settings/PromptCommands";


const form = (patch: Partial<PromptForm>): PromptForm => ({ ...NEW_PROMPT, name: "review", body: "Review it.", ...patch });
const argument = (patch: Partial<(typeof NEW_ARGUMENT)>) => ({ ...NEW_ARGUMENT, name: "focus", ...patch });

describe("the file and the form read each other", () => {
  test.each([
    ["a name and a text", form({})],
    ["a description with a colon and a quote", form({ description: 'Say "hi": now' })],
    ["a hint written as text", form({ argumentHint: "[focus]" })],
    ["an argument with every field", form({ arguments: [argument({ description: "What to look at", required: true })], body: "Look at $focus." })],
    ["an enum with choices", form({ arguments: [argument({ name: "mode", type: "enum", choices: "fast, slow" })] })],
    ["every type", form({ arguments: (["number", "boolean", "session", "file"] as const).map((type) => argument({ name: type, type })) })],
    ["a text with lines, a dollar and a dash", form({ body: "First line\n\n- one $1\n- two $$" })],
  ])("%s", (_what, one) => {
    const parsed = parsePrompt(serializePrompt(one));
    expect(parsed.errors).toEqual([]);
    expect(parsed.form).toEqual(one);
  });

  test("the file is front matter, a line, then the text; defaults are left out", () => {
    expect(serializePrompt(form({ description: "Reviews", arguments: [argument({})] }))).toBe("---\nname: review\ndescription: Reviews\narguments:\n  - name: focus\n---\nReview it.\n");
  });

  test.each([
    ["no front matter: all text, no name", "Just text", { name: "", body: "Just text" }],
    ["a hint as a YAML list reads back as text", "---\nname: a\nargument-hint: [path, mode]\n---\nx", { argumentHint: "[path, mode]" }],
    ["an argument given as a bare name", "---\nname: a\narguments: [focus]\n---\nx", { arguments: [argument({})] }],
    ["Windows line ends", "---\r\nname: a\r\n---\r\nx\r\n", { name: "a", body: "x" }],
  ])("%s", (_what, text, expected) => {
    expect(parsePrompt(text).form).toMatchObject(expected);
  });

  test.each([
    ["front matter that is not YAML", "---\nname: a\n  b: c\n---\nx", "The front matter is not valid YAML"],
    ["a name that is not text", "---\nname: 7\n---\nx", "name is a string"],
    ["arguments that are not a list", "---\nname: a\narguments: 3\n---\nx", "arguments is a list"],
    ["an unknown argument type", "---\nname: a\narguments:\n  - name: b\n    type: color\n---\nx", "type is one of"],
    ["choices that are not a list", "---\nname: a\narguments:\n  - name: b\n    choices: red\n---\nx", "choices is a list"],
    ["a model", "---\nname: a\nmodel: x\n---\nx", "model is not allowed"],
    ["allowed tools", "---\nname: a\nallowed-tools: file_read\n---\nx", "allowed-tools is not allowed"],
    ["override on", "---\nname: a\noverride: true\n---\nx", "override is not allowed"],
    ["confirm on", "---\nname: a\nconfirm: true\n---\nx", "confirm is not allowed"],
  ])("a file with %s is refused", (_what, text, message) => {
    expect(parsePrompt(text).errors.join("\n")).toContain(message);
  });

  test("override and confirm turned off are allowed", () => {
    expect(parsePrompt("---\nname: a\noverride: false\nconfirm: false\n---\nx").errors).toEqual([]);
  });
});

describe("the live check", () => {
  test.each([
    ["a good prompt", form({}), []],
    ["no name", form({ name: "" }), ["Give the prompt a name."]],
    ["a name with capitals", form({ name: "Review" }), ["is not a name"]],
    ["a name with a colon", form({ name: "git:status" }), ["is not a name"]],
    ["a name that starts with a digit", form({ name: "1st" }), ["is not a name"]],
    ["an empty text", form({ body: "  \n" }), ["The text of the prompt is empty."]],
    ["an argument with no name", form({ arguments: [argument({ name: "" })] }), ["Argument 1 needs a name"]],
    ["an argument name with a space", form({ arguments: [argument({ name: "a b" })] }), ["needs a name"]],
    ["the same argument twice", form({ arguments: [argument({}), argument({})] }), ["Argument focus is declared twice."]],
    ["an enum with no choices", form({ arguments: [argument({ type: "enum" })] }), ["Argument focus is an enum and needs choices."]],
  ])("%s", (_what, one, expected) => {
    const { errors } = checkPrompt(one);
    expect(errors.length).toBe(expected.length);
    expected.forEach((message, at) => expect(errors[at]).toContain(message));
  });

  test.each([
    ["a name that is not declared", "Look at $focus.", [], ["$focus is not declared as an argument, so it stays as written."]],
    ["a declared name", "Look at $focus.", [argument({})], []],
    ["the placeholders that need no declaration", "$ARGUMENTS $1 $9 $$ and $$price", [], []],
    ["a name twice is said once", "$a $a $b", [], ["$a is not declared as an argument, so it stays as written.", "$b is not declared as an argument, so it stays as written."]],
  ])("a placeholder: %s is a warning, never an error", (_what, body, args, warnings) => {
    const check = checkPrompt(form({ body, arguments: args }));
    expect(check.errors).toEqual([]);
    expect(check.warnings).toEqual(warnings);
  });

  test.each([
    ["$focus", true],
    ["$$focus $focus_more $1 $ARGUMENTS", false],
    ["$$$focus", true],
  ] as const)("required argument in %s", (body, valid) => {
    const draft = form({ body, arguments: [argument({ required: true })] });
    expect(checkPromptText(serializePrompt(draft)).errors).toEqual(valid ? [] : ["Add $focus to the prompt text or make it optional."]);
  });

  test("the named placeholders of a text", () => {
    expect(namedPlaceholders("$ARGUMENTS $1 $x $$y $x_2")).toEqual(["x", "x_2"]);
  });

  test("a file is checked as the form it reads as, with what it cannot be read as first", () => {
    expect(checkPromptText(serializePrompt(form({}))).errors).toEqual([]);
    expect(checkPromptText("---\nname: a\nmodel: x\n---\n").errors.map((one) => one.split(" ")[0])).toEqual(["model", "The"]);
    expect(checkPromptText("---\nname: a\n  b: c\n---\nx").errors).toHaveLength(1);
  });
});

const row = (name: string, origin: PromptRow["origin"], description = "", args: readonly string[] = []): PromptRow =>
  ({ id: `${name}@${origin}`, name, origin, description, kind: "prompt", arguments: args.map((one) => ({ name: one, description: "", required: false, type: "string" })) }) as unknown as PromptRow;

describe("the library", () => {
  const rows = [row("review", "plugin", "Review the changes", ["focus"]), row("release-notes", "user", "Draft release notes"), row("triage", "workspace", "Triage issues"), row("delegate", "shipped", "Hand a task over")];

  test.each([
    ["all", "", ["review", "release-notes", "triage", "delegate"]],
    ["mine", "", ["release-notes"]],
    ["shipped", "", ["review", "delegate"]],
    ["workspace", "", ["triage"]],
    ["all", "NOTES draft", ["release-notes"]],
    ["all", "focus", ["review"]],
    ["shipped", "release", []],
  ] as const)("origin %s, search %j", (origin, search, expected) => {
    expect(visiblePrompts(rows, origin, search).map((one) => one.name)).toEqual([...expected]);
  });

  test.each([
    ["review", ["review-copy"]],
    ["review", ["review-copy", "review-copy-2"]],
    ["git:status", []],
  ])("a copy of %s under a free name (taken: %j)", (name, taken) => {
    const copy = duplicateOf(form({ name }), taken).name;
    expect(taken).not.toContain(copy);
    expect(copy.startsWith(name.replace(":", "-"))).toBe(true);
    expect(copy).not.toContain(":");
  });
});
