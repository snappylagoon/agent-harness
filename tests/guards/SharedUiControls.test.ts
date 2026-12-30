import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-ast";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { ROOT } from "./SourceScan";

const APP = `apps/${HARNESS_NAME}-app/src`;
const REPLACEMENTS: Readonly<Record<string, string>> = {
  select: "ChoiceSelect or Select",
  optgroup: "SelectGroup",
  dialog: "Dialog or AlertDialog",
  menu: "DropdownMenu",
  progress: "Progress",
  textarea: "Textarea",
};

function literalTypes(value: ts.Node | undefined): readonly string[] {
  if (value === undefined) return [];
  if (ts.isStringLiteralLike(value)) return [value.text.toLowerCase()];
  if (ts.isJsxExpression(value) || ts.isParenthesizedExpression(value)) return literalTypes(value.expression);
  if (ts.isConditionalExpression(value)) return [...literalTypes(value.whenTrue), ...literalTypes(value.whenFalse)];
  return [];
}

function replacementFor(node: ts.JsxOpeningElement | ts.JsxSelfClosingElement, tag: string, attributes: readonly ts.JsxAttribute[]): string | undefined {
  if (Object.hasOwn(REPLACEMENTS, tag)) return REPLACEMENTS[tag];
  if (tag === "option") {
    const datalist = ts.findAncestor(node.parent, (parent) => ts.isJsxElement(parent)
      && ts.isIdentifier(parent.openingElement.tagName)
      && parent.openingElement.tagName.text === "datalist");
    return datalist === undefined ? "SelectItem" : undefined;
  }
  const styled = attributes.some((entry) => {
    const value = entry.initializer;
    return ["className", "style"].includes(entry.name.getText()) && value !== undefined
      && (!ts.isStringLiteralLike(value) || value.text.trim() !== "");
  });
  if (tag === "button") return styled ? undefined : "Button";
  if (tag !== "input") return undefined;
  const types = literalTypes(attributes.find((entry) => entry.name.getText() === "type")?.initializer);
  if (types.includes("checkbox")) return "Switch for a setting or Checkbox for selection";
  if (types.includes("range")) return "Slider";
  return styled || types.some((type) => ["color", "file", "hidden", "radio"].includes(type)) ? undefined : "Input";
}

function sharedControlProblems(path: string, code: string): string[] {
  if (path.startsWith(`${APP}/components/ui/`)) return [];
  // Plain TypeScript has no JSX. Keep parsing escapes that could spell the module name.
  if (path.endsWith(".ts") && !code.includes("native-select") && !code.includes("\\")) return [];
  const source = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
  const problems: string[] = [];
  const report = (node: ts.Node, control: string, replacement: string): void => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    problems.push(`${path}:${line + 1}:${character + 1} use ${replacement} instead of ${control}`);
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined && ts.isStringLiteralLike(node.moduleSpecifier) && /(?:^|\/)native-select(?:\.[cm]?tsx?)?$/.test(node.moduleSpecifier.text)) {
      report(node.moduleSpecifier, "native-select", "ChoiceSelect or Select");
    }

    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName) && /^[a-z]/.test(node.tagName.text)) {
      const tag = node.tagName.text;
      const attributes = node.attributes.properties.filter(ts.isJsxAttribute);
      const replacement = replacementFor(node, tag, attributes);
      if (replacement !== undefined) report(node, `<${tag}>`, replacement);
      const popover = attributes.find((entry) => ["popover", "popovertarget"].includes(entry.name.getText(source).toLowerCase()));
      if (popover !== undefined) report(popover, "native popover attributes", "Popover or DropdownMenu");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}

describe("shared UI controls", () => {
  test.each([
    ["<select />", "ChoiceSelect or Select"],
    ['<option value="A" />', "SelectItem"],
    ['<input type={multiple ? "checkbox" : "radio"} />', "Switch for a setting or Checkbox for selection"],
    ['<input type="range" className="slider" />', "Slider"],
    ['<input className="" />', "Input"],
    ["<textarea />", "Textarea"],
    ["<dialog />", "Dialog or AlertDialog"],
    ["<menu />", "DropdownMenu"],
    ["<progress />", "Progress"],
    ['<button popoverTarget="options" className="trigger" />', "Popover or DropdownMenu"],
    ["<button />", "Button"],
    ['import { NativeSelect as Picker } from "@/components/ui/native-select";', "ChoiceSelect or Select"],
  ])("diagnoses %s and recommends the shared component", (code, replacement) => {
    expect(sharedControlProblems("Screen.tsx", `// documentation\n${code}`)).toEqual([
      expect.stringMatching(new RegExp(`^Screen\\.tsx:2:\\d+ use ${replacement}`)),
    ]);
  });

  test.each([
    'import Picker from "@/components/ui/native-select";',
    String.raw`export * from "@/components/ui/native\u002dselect";`,
  ])("detects native-select in plain TypeScript: %s", (code) => {
    expect(sharedControlProblems("index.ts", code)).toEqual([expect.stringContaining("use ChoiceSelect or Select instead of native-select")]);
  });

  test("accepts shared controls, styled local triggers, and native browser affordances", () => {
    expect(sharedControlProblems("Screen.tsx", `
      const example = "<select>";
      // <textarea />
      <><Select /><DropdownMenu /><Switch /><LinkPreview popover={options} /><button className="text-sm" />
      <input type="file" /><input type="color" /><input type="radio" />
      <input list="names" className="suggestions" /><datalist id="names">{names.map((name) => <option value={name} />)}</datalist>
      <details><summary>Read more</summary></details></>;
    `)).toEqual([]);
    expect(sharedControlProblems(`${APP}/components/ui/primitive.tsx`, "<select />")).toEqual([]);
  });

  test("app features use shared UI controls", () => {
    const paths = [...new Bun.Glob(`${APP}/**/*.{ts,tsx}`).scanSync({ cwd: ROOT })].map((path) => path.replaceAll("\\", "/")).sort();
    const problems = paths.flatMap((path) => sharedControlProblems(path, readFileSync(join(ROOT, path), "utf8")));
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
